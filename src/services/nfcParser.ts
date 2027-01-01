/**
 * Contactless NFC & Windows PC/SC Card Payload Parser
 *
 * STANDARDS SUPPORTED:
 * - NIST SP 800-73 (PIV / DoD CAC) X.509 Card Authentication (5FC101, PIN-free contactless)
 *   & PIV Authentication (5FC105) Subject CN parsing (e.g., "LAST.FIRST.MIDDLE.EDIPI").
 * - NFC Forum Type 4 Tag (ISO/IEC 14443-4) NDEF Well-Known Text ('T') records.
 * - Windows PC/SC Smart Card API (winscard.dll) reader identification for USB Contact
 *   Smart Card readers and integrated Contactless / NFC modules.
 *
 * PRIVACY & SECURITY RULES:
 * 1. Immediately strip numeric EDIPI / DoD ID suffixes from X.509 Common Names.
 * 2. Never retain, log, or transmit raw X.509 certificates, CHUIDs, FASC-Ns, or UIDs.
 * 3. Never request a card PIN; only read PIN-free public data elements.
 */

import { BarcodeParseResult } from '../types';
import { formatDisplayName, parseBarcodePayload } from './barcodeParser';

export interface NfcReaderInfo {
  name: string;
  isContactless: boolean;
  isPanasonicFzM1Match?: boolean;
  cardPresent: boolean;
}

export interface NfcCardEvent {
  kind: 'piv_cn' | 'ndef_text' | 'unsupported_card';
  readerName: string;
  subjectCn?: string;
  ndefText?: string;
  cardType?: string;
  errorMessage?: string;
  receivedAt?: string;
}

export interface NfcStatus {
  state: 'idle' | 'listening' | 'unavailable' | 'error';
  readers: NfcReaderInfo[];
  selectedReader: string;
  message?: string;
}

/**
 * Identifies contactless / NFC PC/SC smart card reader names reported by Windows winscard.dll.
 */
export function isContactlessReaderName(readerName: string): boolean {
  if (!readerName) return false;
  const lower = readerName.toLowerCase();
  return (
    lower.includes('android nfc') ||
    lower.includes('web nfc') ||
    lower.includes('nxp') ||
    lower.includes('pn54') ||
    lower.includes('pn71') ||
    (lower.includes('identiv') && (lower.includes('cl') || lower.includes('nfc') || lower.includes('contactless') || lower.includes('3700') || lower.includes('4701'))) ||
    lower.includes('contactless') ||
    lower.includes('nfc') ||
    lower.includes('picc') ||
    lower.includes('rfid') ||
    lower.includes('felica') ||
    lower.includes('acr122') ||
    lower.includes('acr125') ||
    lower.includes('omnikey 502') ||
    lower.includes('omnikey 512') ||
    lower.includes('omnikey 542')
  );
}

/**
 * Picks the best default PC/SC reader across all connected Windows Smart Card & NFC readers.
 */
export function selectPreferredNfcReader(readers: NfcReaderInfo[], savedReader?: string): string {
  if (!readers.length) return '';
  if (savedReader && readers.some((r) => r.name === savedReader)) {
    return savedReader;
  }
  const withCard = readers.find((r) => r.cardPresent);
  if (withCard) return withCard.name;
  const contactless = readers.find((r) => r.isContactless);
  if (contactless) return contactless.name;
  return readers[0].name;
}

/**
 * Extracts a sanitized display name ("LAST, FIRST" or "LAST, FIRST M") from a
 * DoD CAC / PIV X.509 Subject Common Name (CN), stripping numeric EDIPI/DoD IDs.
 *
 * Examples:
 * - "GAKURIA.MARTIN.G.1234567890" -> "GAKURIA, MARTIN G"
 * - "CN=DOE.JOHN.A.0987654321, OU=USA, O=U.S. Government" -> "DOE, JOHN A"
 * - "O'CONNOR.MARY-JANE.1234567890" -> "O'CONNOR, MARY-JANE"
 * - "SMITH.JANE.MARIE.1234567890" -> "SMITH, JANE M"
 */
const GENERATIONAL_SUFFIXES = new Set(['JR', 'SR', 'II', 'III', 'IV', 'V']);

export function parsePivSubjectCn(rawSubjectOrCn: string): BarcodeParseResult {
  if (!rawSubjectOrCn || typeof rawSubjectOrCn !== 'string') {
    return {
      status: 'malformed',
      errorMessage: 'Empty cardholder certificate subject.',
    };
  }

  let cn = rawSubjectOrCn.trim();

  // If a full X.509 Distinguished Name was passed, extract the CN= component
  // (handles comma or plus multi-valued RDN separators)
  const cnMatch = cn.match(/(?:^|[,+]\s*)CN\s*=\s*([^,+]+)/i);
  if (cnMatch) {
    cn = cnMatch[1].trim();
  }

  // Strip surrounding quotes if present in X.509 DN formatting
  if (cn.length >= 2 && cn.startsWith('"') && cn.endsWith('"')) {
    cn = cn.slice(1, -1).trim();
  }

  // Strip trailing parenthetical affiliation notes in federal PIV subjects, e.g. "(Affiliate)"
  cn = cn.replace(/\s*\([^)]*\)\s*$/, '').trim();

  // Standard DoD CAC / PIV dot-separated format: LAST.FIRST[.MIDDLE][.SUFFIX][.EDIPI]
  if (cn.includes('.')) {
    const rawParts = cn
      .split('.')
      .map((p) => p.trim())
      .filter(Boolean);

    // Strip any purely numeric segments (EDIPI / 10-digit DoD ID) immediately
    const alphaParts = rawParts.filter((p) => !/^\d+$/.test(p));

    if (alphaParts.length >= 2) {
      let last = alphaParts[0];
      const first = alphaParts[1];
      let middleRaw = '';

      if (alphaParts.length === 3) {
        const thirdUpper = alphaParts[2].replace(/\./g, '').toUpperCase();
        if (GENERATIONAL_SUFFIXES.has(thirdUpper)) {
          last = `${last} ${thirdUpper}`;
        } else {
          middleRaw = alphaParts[2];
        }
      } else if (alphaParts.length >= 4) {
        middleRaw = alphaParts[2];
        const fourthUpper = alphaParts[3].replace(/\./g, '').toUpperCase();
        if (GENERATIONAL_SUFFIXES.has(fourthUpper)) {
          last = `${last} ${fourthUpper}`;
        }
      }

      const middleInitial = middleRaw ? middleRaw.charAt(0) : '';
      const displayName = formatDisplayName(first, last, middleInitial);

      if (displayName) {
        return {
          status: 'success',
          displayName,
          sourceType: 'nfc',
          rawSymbology: 'PC/SC Smart Card (PIV/CAC X.509)',
          uncertaintyWarning:
            'Scanned with NFC / Smart Card interface (EDIPI discarded). Verify attendee name.',
        };
      }
    }
  }

  // Fallback for "LAST, FIRST M" style PIV CN (e.g., civilian/agency PIV cards)
  const commaMatch = cn.match(/^([A-Za-z][A-Za-z'\-\s]{0,30}),\s*([A-Za-z][A-Za-z'\-\s]{0,30})(?:\s+([A-Za-z])\.?)?$/);
  if (commaMatch) {
    const displayName = formatDisplayName(commaMatch[2], commaMatch[1], commaMatch[3]);
    if (displayName) {
      return {
        status: 'success',
        displayName,
        sourceType: 'nfc',
        rawSymbology: 'PC/SC Smart Card (PIV X.509)',
        uncertaintyWarning:
          'Scanned with NFC / Smart Card interface. Verify attendee name.',
      };
    }
  }

  return {
    status: 'unsupported',
    rawSymbology: 'NFC / PC/SC',
    errorMessage:
      'Contactless card certificate did not match a verified PIV/CAC cardholder name format. Use front barcode scan or Manual Entry.',
  };
}

/**
 * Parses an NFC Forum Type 4 NDEF Text Record payload.
 * Supports:
 * 1. Standard DoD CAC fixed-width / SYNTHETIC payloads stored in NDEF text
 * 2. Explicit structured attendee badge text: "CHECKIN:LAST:FIRST[:MI[:UNIT]]"
 * 3. Clean "LAST, FIRST [M]" NDEF badge text
 */
export function parseNfcNdefText(rawText: string): BarcodeParseResult {
  if (!rawText || typeof rawText !== 'string' || !rawText.trim()) {
    return {
      status: 'malformed',
      errorMessage: 'NFC tag NDEF text record was empty.',
    };
  }

  const trimmed = rawText.trim();

  // Check if the NDEF text contains a standard CAC / synthetic payload (pass rawText before trimming trailing MI spaces!)
  const standardParse = parseBarcodePayload(rawText);
  if (standardParse.status === 'success') {
    return {
      ...standardParse,
      sourceType: standardParse.isSynthetic ? undefined : 'nfc',
      rawSymbology: standardParse.isSynthetic
        ? 'NFC NDEF (Synthetic Demo)'
        : 'NFC NDEF (Verified Badge Payload)',
    };
  }

  // Structured Check-in NFC badge format: CHECKIN:LAST:FIRST[:MI] (Name-only retention)
  if (trimmed.toUpperCase().startsWith('CHECKIN:')) {
    const parts = trimmed.split(':');
    const last = parts[1] || '';
    const first = parts[2] || '';
    const mi = parts[3] || '';
    const displayName = formatDisplayName(first, last, mi);
    if (displayName) {
      return {
        status: 'success',
        displayName,
        sourceType: 'nfc',
        rawSymbology: 'NFC NDEF (Check-in Badge • Name Only)',
      };
    }
  }

  // Clean "LAST, FIRST [M]" NFC badge text
  const commaMatch = trimmed.match(/^([A-Za-z][A-Za-z'\-\s]{0,30}),\s*([A-Za-z][A-Za-z'\-\s]{0,30})(?:\s+([A-Za-z])\.?)?$/);
  if (commaMatch) {
    const displayName = formatDisplayName(commaMatch[2], commaMatch[1], commaMatch[3]);
    if (displayName) {
      return {
        status: 'success',
        displayName,
        sourceType: 'nfc',
        rawSymbology: 'NFC NDEF Text Tag',
      };
    }
  }

  return {
    status: 'unsupported',
    rawSymbology: 'NFC NDEF',
    errorMessage:
      'NFC tag text is not in a supported check-in format. Please scan the front PDF417 barcode or use Manual Entry.',
  };
}

/**
 * Unified dispatcher for events emitted by the Windows PC/SC NFC reader bridge.
 */
export function parseNfcCardEvent(event: NfcCardEvent): BarcodeParseResult {
  const isNfcSource =
    event.kind === 'ndef_text' ||
    isContactlessReaderName(event.readerName) ||
    Boolean(event.cardType && /nfc|contactless/i.test(event.cardType));

  if (event.kind === 'piv_cn' && event.subjectCn) {
    const parsed = parsePivSubjectCn(event.subjectCn);
    if (parsed.status === 'success') {
      return {
        ...parsed,
        sourceType: isNfcSource ? 'nfc' : 'barcode',
      };
    }
    return parsed;
  }
  if (event.kind === 'ndef_text' && event.ndefText) {
    return parseNfcNdefText(event.ndefText);
  }
  return {
    status: 'unsupported',
    rawSymbology: event.cardType || 'NFC / PC/SC',
    errorMessage:
      event.errorMessage ||
      `Card detected on ${event.readerName}, but no PIN-free cardholder name was exposed over NFC. For contact-only CACs, scan the front PDF417 barcode or use Manual Entry.`,
  };
}
