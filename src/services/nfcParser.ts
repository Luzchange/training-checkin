/**
 * Contactless NFC & Windows PC/SC (Panasonic Toughpad FZ-M1) Card Payload Parser
 *
 * STANDARDS SUPPORTED:
 * - NIST SP 800-73 (PIV / DoD CAC) X.509 Card Authentication (5FC101, PIN-free contactless)
 *   & PIV Authentication (5FC105) Subject CN parsing (e.g., "LAST.FIRST.MIDDLE.EDIPI").
 * - NFC Forum Type 4 Tag (ISO/IEC 14443-4) NDEF Well-Known Text ('T') records.
 * - Windows PC/SC Smart Card API (winscard.dll) reader identification, prioritizing
 *   Panasonic Toughpad FZ-M1 integrated NFC/contactless modules (NXP/Identiv/CCID).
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
  isPanasonicFzM1Match: boolean;
  cardPresent: boolean;
}

export interface NfcCardEvent {
  kind: 'piv_cn' | 'ndef_text' | 'unsupported_card';
  readerName: string;
  subjectCn?: string;
  ndefText?: string;
  cardType?: string;
  errorMessage?: string;
  receivedAt: string;
}

export interface NfcStatus {
  state: 'idle' | 'listening' | 'unavailable' | 'error';
  readers: NfcReaderInfo[];
  selectedReader: string;
  message?: string;
}

/**
 * Identifies Panasonic Toughpad/Toughbook FZ-M1 integrated NFC / contactless
 * PC/SC smart card reader names reported by Windows winscard.dll.
 */
export function isPanasonicFzM1ReaderName(readerName: string): boolean {
  if (!readerName) return false;
  const lower = readerName.toLowerCase();
  return (
    lower.includes('panasonic') ||
    lower.includes('fz-m1') ||
    lower.includes('toughpad') ||
    lower.includes('nxp') ||
    lower.includes('pn54') ||
    lower.includes('pn71') ||
    (lower.includes('identiv') && (lower.includes('cl') || lower.includes('nfc') || lower.includes('contactless'))) ||
    lower.includes('contactless') ||
    lower.includes('nfc') ||
    lower.includes('picc')
  );
}

/**
 * Picks the best default PC/SC reader, preferring Panasonic FZ-M1 / contactless NFC readers.
 */
export function selectPreferredNfcReader(readers: NfcReaderInfo[], savedReader?: string): string {
  if (!readers.length) return '';
  if (savedReader && readers.some((r) => r.name === savedReader)) {
    return savedReader;
  }
  const panasonicMatch = readers.find((r) => r.isPanasonicFzM1Match);
  if (panasonicMatch) return panasonicMatch.name;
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
export function parsePivSubjectCn(rawSubjectOrCn: string): BarcodeParseResult {
  if (!rawSubjectOrCn || typeof rawSubjectOrCn !== 'string') {
    return {
      status: 'malformed',
      errorMessage: 'Empty cardholder certificate subject.',
    };
  }

  let cn = rawSubjectOrCn.trim();

  // If a full X.509 Distinguished Name was passed, extract the CN= component
  const cnMatch = cn.match(/(?:^|,\s*)CN\s*=\s*([^,]+)/i);
  if (cnMatch) {
    cn = cnMatch[1].trim();
  }

  // Strip surrounding quotes if present in X.509 DN formatting
  if (cn.length >= 2 && cn.startsWith('"') && cn.endsWith('"')) {
    cn = cn.slice(1, -1).trim();
  }

  // Standard DoD CAC / PIV dot-separated format: LAST.FIRST[.MIDDLE][.EDIPI]
  if (cn.includes('.')) {
    const rawParts = cn
      .split('.')
      .map((p) => p.trim())
      .filter(Boolean);

    // Strip any purely numeric segments (EDIPI / 10-digit DoD ID) immediately
    const alphaParts = rawParts.filter((p) => !/^\d+$/.test(p));

    if (alphaParts.length >= 2) {
      const last = alphaParts[0];
      const first = alphaParts[1];
      const middleRaw = alphaParts.length >= 3 ? alphaParts[2] : '';
      const middleInitial = middleRaw ? middleRaw.charAt(0) : '';
      const displayName = formatDisplayName(first, last, middleInitial);

      if (displayName) {
        return {
          status: 'success',
          displayName,
          rawSymbology: 'NFC / PC/SC (PIV/CAC X.509)',
          uncertaintyWarning:
            'Read locally via Windows PC/SC NFC/Smart Card interface (EDIPI discarded). Verify attendee name.',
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
        rawSymbology: 'NFC / PC/SC (PIV X.509)',
        uncertaintyWarning:
          'Read locally via Windows PC/SC NFC/Smart Card interface. Verify attendee name.',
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

  // Check if the NDEF text contains a standard CAC / synthetic payload
  const standardParse = parseBarcodePayload(trimmed);
  if (standardParse.status === 'success') {
    return {
      ...standardParse,
      rawSymbology: standardParse.isSynthetic
        ? 'NFC NDEF (Synthetic Demo)'
        : 'NFC NDEF (Verified Badge Payload)',
    };
  }

  // Structured Check-in NFC badge format: CHECKIN:LAST:FIRST[:MI[:UNIT]]
  if (trimmed.toUpperCase().startsWith('CHECKIN:')) {
    const parts = trimmed.split(':');
    const last = parts[1] || '';
    const first = parts[2] || '';
    const mi = parts[3] || '';
    const unit = parts[4] ? parts[4].trim() : undefined;
    const displayName = formatDisplayName(first, last, mi);
    if (displayName) {
      return {
        status: 'success',
        displayName,
        unit,
        rawSymbology: 'NFC NDEF (Check-in Badge)',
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
  if (event.kind === 'piv_cn' && event.subjectCn) {
    return parsePivSubjectCn(event.subjectCn);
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
