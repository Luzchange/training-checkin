/**
 * Barcode Parser Service
 *
 * AUTHORITATIVE SPECIFICATION:
 * - DoD ID Bar Code SDK Formats v7.5.0 (September 2012)
 * - Defense Manpower Data Center (DMDC) Common Access Card (CAC) Specification
 * - Version 1 (88 chars) and Version N (89 chars) PDF417 fixed-width format:
 *   - Offset 0 (len 1): Barcode Version ('1' or 'N')
 *   - Offset 1..6 (len 6): Personal Designator Identifier (PDI) [Base-32, PII - Discarded]
 *   - Offset 7 (len 1): Personal Designator Type (PDT) [PII - Discarded]
 *   - Offset 8..14 (len 7): EDIPI / DoD ID Number [Base-32, PII - Discarded]
 *   - Offset 15..34 (len 20): Cardholder First Name [Space-padded, Retained]
 *   - Offset 35..60 (len 26): Cardholder Last Name [Space-padded, Retained]
 *   - Offset 61..64 (len 4): Date of Birth [Base-32 days since 1000-01-01 - Discarded]
 *   - Offset 65..66 (len 2): Personnel Category Code [Discarded]
 *   - Offset 67..74 (len 8): Card Instance / Expiration / Subcategory [Discarded]
 *   - Offset 75 (len 1): Branch of Service / Agency Code [Discarded - Name-Only Mode]
 *   - Offset 76..87 (len 12): Rank / Pay Grade / Card Security data [Discarded]
 *   - Offset 88 (len 1): Cardholder Middle Initial (Version N only) [Retained]
 *
 * PRIVACY & SECURITY RULES:
 * 1. Never retain, log, or persist raw barcode payloads or images.
 * 2. Never extract, store, or transmit EDIPI, SSN, DOB, or card serial numbers.
 * 3. Enforce maximum input length limit (2048 chars) to prevent ReDoS / DoS.
 * 4. Never evaluate raw payloads as HTML or executable code.
 * 5. Distinctly mark synthetic demo scans so they are never confused with real scans.
 * 6. Speculative fallbacks that guess names from arbitrary patterns are rejected.
 */

import { BarcodeParseResult } from '../types';

export const MAX_BARCODE_PAYLOAD_LENGTH = 2048;

/**
 * Validates and strips dangerous control characters.
 */
function cleanString(str: string): string {
  return str.replace(/[\x00-\x1F\x7F-\x9F]/g, '').trim();
}

/**
 * Sanitizes a name component:
 * - Trims external whitespace.
 * - Converts to uppercase.
 * - Allows letters, spaces, hyphens, and apostrophes (e.g. "O'CONNOR", "SMITH-JONES", "ST. JOHN").
 * - Does not alter spelling or strip valid internal characters.
 */
function sanitizeNamePart(part: string): string {
  const cleaned = cleanString(part).toUpperCase();
  // Allow letters, hyphens, apostrophes, periods, and internal spaces
  return cleaned
    .replace(/^[^A-Z]+/, '')
    .replace(/[^A-Z]+$/, '');
}

/**
 * Format raw names into standard roster format: "LAST, FIRST" or "LAST, FIRST M"
 */
export function formatDisplayName(first: string, last: string, middleInitial?: string): string {
  const f = sanitizeNamePart(first);
  const l = sanitizeNamePart(last);
  const m = middleInitial ? cleanString(middleInitial).toUpperCase().charAt(0) : '';

  if (!l && !f) return '';
  if (!f) return l;
  if (!l) return f;

  // If the first name field already contains a middle initial or multiple words (e.g. "MARTIN G"),
  // use that and do not append a trailing initial from charAt(88).
  if (/\s+[A-Z](\.?)$/.test(f)) {
    return `${l}, ${f}`;
  }

  return m && /[A-Z]/.test(m) ? `${l}, ${f} ${m}` : `${l}, ${f}`;
}

/**
 * Strips AAMVA placeholder tokens ("NONE", "N/A") used by jurisdictions when a name part
 * (most commonly middle name `DADNONE`) is absent.
 */
function cleanAamvaNameValue(raw: string): string {
  const cleaned = cleanString(raw).replace(/\$/g, ' ').trim();
  if (/^(NONE|N\/A|NA|NULL|UNAVAILABLE)$/i.test(cleaned)) {
    return '';
  }
  return cleaned;
}

/**
 * Parses AAMVA CDS (v1–v10) PDF417 Driver's License / State ID barcodes.
 * Extracts ONLY cardholder name fields (`DCS`/`DAB`, `DAC`, `DAD`, `DCT`, `DAA`),
 * strictly discarding license numbers (`DAQ`), DOB (`DBB`), addresses (`DAG`), and all other PII.
 */
export function parseAamvaIdBarcode(rawPayload: string): BarcodeParseResult | null {
  const hasAnsiHeader = /ANSI\s+\d{6}/i.test(rawPayload) || rawPayload.includes('@\n') || rawPayload.includes('@\r');
  const lines = rawPayload.split(/[\r\n\x1c\x1d\x1e]+/);

  const fields: Record<string, string> = {};
  for (const rawLine of lines) {
    let line = rawLine.trim();
    if (!line) continue;

    // The first data element frequently sits directly at the tail of the ANSI header
    // right after the "DL" or "ID" subfile designator (e.g., "...DLDAQ12345" or "DLDCSADAMS").
    const ansiSubfileMatch = line.match(/ANSI\s+\d+.*?(?:DL|ID)(D[A-Z]{2}.*)$/i);
    if (ansiSubfileMatch) {
      line = ansiSubfileMatch[1];
    } else if (/^(?:DL|ID)D[A-Z]{2}/.test(line)) {
      line = line.slice(2);
    }

    if (/^D[A-Z]{2}/.test(line)) {
      const code = line.slice(0, 3).toUpperCase();
      const value = line.slice(3);
      // Retain first occurrence of only name-related AAMVA element IDs; ignore PII fields
      if (
        (code === 'DCS' ||
          code === 'DAB' ||
          code === 'DAC' ||
          code === 'DAD' ||
          code === 'DCT' ||
          code === 'DAA') &&
        fields[code] === undefined
      ) {
        fields[code] = value;
      }
    }
  }

  const hasStructuredNameElements =
    Boolean(fields.DCS || fields.DAB) && Boolean(fields.DAC || fields.DCT);
  const hasLegacyFullName = hasAnsiHeader && Boolean(fields.DAA);

  if (!hasAnsiHeader && !hasStructuredNameElements && !hasLegacyFullName) {
    return null;
  }

  let lastName = cleanAamvaNameValue(fields.DCS || fields.DAB || '');
  let firstName = cleanAamvaNameValue(fields.DAC || '');
  let middleName = cleanAamvaNameValue(fields.DAD || '');

  // AAMVA v2/v3 `DCT` encodes combined Given Names (e.g., "JOHN QUINCY" or "JOHN,QUINCY")
  if (!firstName && fields.DCT) {
    const given = cleanAamvaNameValue(fields.DCT.replace(/,/g, ' '));
    const parts = given.split(/\s+/).filter(Boolean);
    if (parts.length > 0) {
      firstName = parts[0];
      if (!middleName && parts.length > 1) {
        middleName = parts[1];
      }
    }
  }

  // AAMVA v1 `DAA` encodes Full Driver Name (typically "LAST,FIRST,MIDDLE" or "LAST$FIRST$MIDDLE")
  if ((!lastName || !firstName) && fields.DAA) {
    const daaRaw = cleanString(fields.DAA);
    if (daaRaw.includes(',') || daaRaw.includes('$')) {
      const parts = daaRaw
        .split(/[,$]+/)
        .map((p) => cleanAamvaNameValue(p))
        .filter(Boolean);
      if (parts.length >= 2) {
        lastName = lastName || parts[0];
        firstName = firstName || parts[1];
        if (!middleName && parts[2]) {
          middleName = parts[2];
        }
      }
    } else {
      const parts = cleanAamvaNameValue(daaRaw).split(/\s+/).filter(Boolean);
      if (parts.length >= 2) {
        firstName = firstName || parts[0];
        lastName = lastName || parts[parts.length - 1];
        if (!middleName && parts.length >= 3) {
          middleName = parts[1];
        }
      }
    }
  }

  const mi = middleName ? sanitizeNamePart(middleName).charAt(0) : '';
  const displayName = formatDisplayName(firstName, lastName, mi);

  if (displayName && lastName && firstName) {
    return {
      status: 'success',
      displayName,
      rawSymbology: 'PDF417 (AAMVA DL/ID)',
    };
  }

  return null;
}

/**
 * Normalizes documented hardware scanner framing wrappers without shifting fixed-width offsets:
 * - Strips UTF-8 BOM (\uFEFF) and leading/trailing transmission framing control chars
 *   (NUL \x00, STX \x02, ETX \x03, EOT \x04, FS \x1C, GS \x1D, RS \x1E, CR, LF, Tab).
 * - Strips leading spaces (DoD CAC index 0 is always version '1'/'N' or 'IDUS', never a space).
 * - Strips ISO/IEC 15424 AIM Symbology Identifier prefixes (e.g. ]L0-]L9 for PDF417, ]A0-]A7 for Code 39, ]C0-]C4, ]Q0-]Q6, ]d0-]d6).
 * - Strips matching outer double-quotes (if emitted by a CLI scanner wrapper) or Code 39 '*' delimiters.
 * - Preserves internal fixed-width space padding up to 89 chars.
 */
export function normalizeScannerWrapper(rawPayload: string): string {
  let normalized = rawPayload
    .replace(/^\uFEFF/, '')
    .replace(/^[\x00\x02\x1c\x1d\x1e\r\n\t ]+/, '')
    .replace(/[\x00\x03\x04\x1c\x1d\x1e\r\n\t]+$/, '');

  // Strip surrounding quotes if an external scanner CLI wraps its output
  if (normalized.length >= 2 && normalized.startsWith('"') && normalized.endsWith('"')) {
    normalized = normalized.slice(1, -1);
  }

  // Strip ISO/IEC 15424 AIM Symbology Identifiers (case-insensitive for Caps-Lock HID scanners)
  // Must occur BEFORE version detection so e.g. ']L1N...' does not misread '1' as CAC v1.
  normalized = normalized.replace(/^\](?:[Ll][0-9]|[Aa][0-7]|[Cc][0-4]|[Qq][0-6]|[Dd][0-6])/, '');

  // Strip optional Code 39 start/stop asterisks
  if (normalized.startsWith('*') && normalized.endsWith('*') && normalized.length > 2) {
    normalized = normalized.substring(1, normalized.length - 1);
  }

  // If extra trailing spaces extend beyond 89 chars, trim only the excess beyond 89 chars
  // so an 89-char Version N CAC with a blank (' ') middle initial or space-padded tail is NOT truncated!
  if (normalized.length > 89 && / +$/.test(normalized)) {
    const withoutTrailing = normalized.replace(/ +$/, '');
    if (withoutTrailing.length <= 89 && /^[1Nn][A-Za-z0-9]{14}/.test(withoutTrailing)) {
      normalized = normalized.slice(0, 89);
    } else {
      normalized = withoutTrailing;
    }
  }

  return normalized;
}

/**
 * Validates whether a 65..89 character string matches the strict DoD ID Bar Code SDK v7.5.0
 * fixed-width CAC front PDF417 structure (even if a scanner stripped trailing spaces from
 * a blank middle initial or space-padded civilian/contractor rank fields, or inverted case via Caps Lock).
 */
function normalizeCacFixedWidthCandidate(normalized: string): string | null {
  if (normalized.length === 88 || normalized.length === 89) {
    const v = normalized.charAt(0).toUpperCase();
    if (v === '1' || v === 'N' || v === '2' || v === '3' || v === 'M') {
      return normalized;
    }
  }

  // Handle right-trimmed or padded CAC v1/vN/v2 payloads (length 61..99):
  // - Post-2011 SSN-redacted CACs often have spaces in PDI (indices 1..6, e.g. '      ').
  // - Cardholders without a middle initial (or civilian/contractor cards with space-padded rank)
  //   arrive at 61..87 chars when scanners strip trailing spaces.
  const rightTrimmed = normalized.replace(/ +$/, '');
  if (rightTrimmed.length >= 61 && rightTrimmed.length <= 99) {
    const v = rightTrimmed.charAt(0).toUpperCase();
    if (v === '1' || v === 'N' || v === '2' || v === '3' || v === 'M') {
      // Indices 1..7 (7 chars): PDI (6, alphanumeric or spaces on SSN-redacted CACs) + PDT (1, alphanumeric or space)
      // Indices 8..14 (7 chars): Base-32 EDIPI (alphanumeric)
      // Indices 15..34 (20 chars): First Name (printable name chars + space padding, >= 1 letter)
      // Indices 35..60 (26 chars): Last Name (printable name chars + space padding, >= 2 letters)
      const pdiPdt = rightTrimmed.substring(1, 8);
      const edipiBase32 = rightTrimmed.substring(8, 15);
      const firstField = rightTrimmed.substring(15, 35);
      const lastField = rightTrimmed.substring(35, 61);
      const dobField = rightTrimmed.length >= 65 ? rightTrimmed.substring(61, 65) : '0000';

      const validHeader =
        /^[A-Za-z0-9 ]{7}$/.test(pdiPdt) && /^[A-Za-z0-9 ]{7}$/.test(edipiBase32) && /[A-Za-z0-9]{4,}/.test(edipiBase32);
      const validNames =
        /^[A-Za-z0-9 '\-.,]+$/.test(firstField) &&
        /^[A-Za-z0-9 '\-.,]+$/.test(lastField) &&
        /[A-Za-z]+/.test(firstField) &&
        /[A-Za-z]{2,}/.test(lastField);
      const validDob = /^[A-Za-z0-9 ]{0,4}$/.test(dobField);

      if (validHeader && validNames && validDob) {
        if (rightTrimmed.length > 89) {
          return rightTrimmed.slice(0, 89);
        }
        const targetLen = v === '1' ? 88 : 89;
        return rightTrimmed.padEnd(targetLen, ' ');
      }
    }
  }

  return null;
}

/**
 * Parses DoD Uniformed Services / Sponsor & Dependent PDF417 barcodes prefixed with "IDUS".
 * Layout:
 * - Offset 0..3 (len 4): "IDUS" literal header
 * - Offset 4 (len 1): Barcode version (e.g., '1'..'9', 'M')
 * - Offset 5..8 (len 4): PDF417 Size (2) + Checksum (1) + RSize (1)
 * - Offset 9 (len 1): Sponsor Flag ('1' = Sponsor, '0' = Dependent)
 * - Offset 10..36 (len 27): Cardholder Name ("LAST, FIRST M" or "LAST<FIRST<M") [Retained]
 * - Offset 37+ : PDI / EDIPI / Sequence / Dates [Strictly Discarded]
 */
export function parseDodIdusBarcode(normalizedPayload: string): BarcodeParseResult | null {
  if (!normalizedPayload || normalizedPayload.length < 37) {
    return null;
  }

  if (normalizedPayload.substring(0, 4).toUpperCase() !== 'IDUS') {
    return null;
  }

  const versionChar = normalizedPayload.charAt(4).toUpperCase();
  const sponsorFlag = normalizedPayload.charAt(9);
  if (!/^[A-Z0-9]$/.test(versionChar) || (sponsorFlag !== '0' && sponsorFlag !== '1')) {
    return null;
  }

  const rawNameBlock = cleanString(normalizedPayload.substring(10, 37));
  if (!rawNameBlock || !/[A-Za-z]{2,}/.test(rawNameBlock)) {
    return null;
  }

  let last = '';
  let first = '';
  let mi = '';

  if (rawNameBlock.includes(',')) {
    const [lastPart, restPart = ''] = rawNameBlock.split(',', 2);
    last = lastPart.trim();
    const givenTokens = restPart.trim().split(/\s+/).filter(Boolean);
    first = givenTokens[0] || '';
    mi = givenTokens[1] ? givenTokens[1].charAt(0) : '';
  } else if (rawNameBlock.includes('<')) {
    const parts = rawNameBlock.split('<').map((p) => p.trim()).filter(Boolean);
    last = parts[0] || '';
    first = parts[1] || '';
    mi = parts[2] ? parts[2].charAt(0) : '';
  } else {
    const tokens = rawNameBlock.split(/\s+/).filter(Boolean);
    if (tokens.length >= 2) {
      last = tokens[0];
      first = tokens[1];
      mi = tokens[2] ? tokens[2].charAt(0) : '';
    }
  }

  const displayName = formatDisplayName(first, last, mi);
  if (!displayName || !last || !first) {
    return null;
  }

  return {
    status: 'success',
    displayName,
    rawSymbology: `PDF417 (DoD IDUS Spec v${versionChar})`,
    uncertaintyWarning:
      'Parsed using DoD Uniformed Services (IDUS) PDF417 format. Verify attendee name accuracy.',
  };
}

/**
 * DoD CAC Front Barcode Parser
 * Strictly implements DoD ID Bar Code v7.5.0 layout specifications.
 */
export function parseRealCacBarcode(rawPayload: string): BarcodeParseResult {
  if (!rawPayload || typeof rawPayload !== 'string') {
    return {
      status: 'malformed',
      errorMessage: 'Scanned payload is empty or invalid.',
    };
  }

  if (rawPayload.length > MAX_BARCODE_PAYLOAD_LENGTH) {
    return {
      status: 'oversized',
      errorMessage: `Payload exceeds safety limit (${rawPayload.length} > ${MAX_BARCODE_PAYLOAD_LENGTH}).`,
    };
  }

  const normalized = normalizeScannerWrapper(rawPayload);
  const trimmed = normalized.trim();

  // 1. Check for standard 88/89-character fixed-width CAC PDF417 format
  // (including right-trimmed payloads when scanners strip trailing spaces from blank MI/rank,
  //  and Caps-Lock inverted HID keyboard-wedge output where 'N' arrives as 'n')
  const target88 = normalizeCacFixedWidthCandidate(normalized);

  if (target88 && (target88.length === 88 || target88.length === 89)) {
    const versionChar = target88.charAt(0).toUpperCase();
    if (
      versionChar === '1' ||
      versionChar === 'N' ||
      versionChar === '2' ||
      versionChar === '3' ||
      versionChar === 'M'
    ) {
      try {
        // Authoritative DoD ID Bar Code SDK Formats v7.5.0 offsets:
        // Version: index 0 (1 char)
        // PDI: indices 1..6 (6 chars)
        // PDT: index 7 (1 char)
        // EDIPI: indices 8..14 (7 chars: Base-32 encoded 10-digit number)
        // First Name: indices 15..34 (20 chars, space-padded) -> substring(15, 35)
        // Last Name: indices 35..60 (26 chars, space-padded) -> substring(35, 61)
        // Middle Initial: index 88 (89th character if Version N/2/3/M) -> charAt(88)
        const firstNameRaw = target88.substring(15, 35);
        const lastNameRaw = target88.substring(35, 61);
        let middleInitial = '';

        if (target88.length === 89 && versionChar !== '1') {
          middleInitial = target88.charAt(88);
        }

        const displayName = formatDisplayName(firstNameRaw, lastNameRaw, middleInitial);

        // STRICT NAME-ONLY RETENTION:
        // Only cardholder displayName ("LAST, FIRST" or "LAST, FIRST M") is retained.
        // Branch, Rank, PDI, PDT, EDIPI, DOB, and Card Serial are immediately discarded.
        if (displayName.length > 0) {
          return {
            status: 'success',
            displayName,
            rawSymbology: `PDF417 (DoD CAC Front Spec v${versionChar} • Name Only)`,
            uncertaintyWarning:
              'Name-only CAC scan (all ID numbers, branch, rank, and dates discarded). Verify attendee name.',
          };
        }
      } catch {
        return {
          status: 'malformed',
          errorMessage: 'Error extracting name fields from barcode layout.',
        };
      }
    }
  }

  // 1b. Check for DoD Uniformed Services / Sponsor & Dependent "IDUS" PDF417 format
  const idusResult = parseDodIdusBarcode(normalized);
  if (idusResult) {
    return idusResult;
  }

  // 1c. Check for Name-Only Air-Gapped Phone Relay QR ("CHECKIN:LAST:FIRST[:MI]")
  if (trimmed.toUpperCase().startsWith('CHECKIN:')) {
    const parts = trimmed.split(':');
    const last = parts[1] || '';
    const first = parts[2] || '';
    const mi = parts[3] || '';
    const relayName = formatDisplayName(first, last, mi);
    if (relayName) {
      return {
        status: 'success',
        displayName: relayName,
        rawSymbology: 'QR Relay (Phone Name-Only)',
      };
    }
  }

  // 2. Check for AAMVA / State ID format (Standard PDF417 for Driver's Licenses / State IDs)
  const aamvaResult = parseAamvaIdBarcode(rawPayload);
  if (aamvaResult) {
    return aamvaResult;
  }

  // 3. Check for Back Linear Code 39 Barcode (Typically 18 characters, e.g. "1..." or "N...")
  // The back linear barcode ONLY encodes the base-32 EDIPI (DoD ID), never cardholder names.
  const trimmedUpper = trimmed.toUpperCase();
  if (trimmed.length === 18 && (trimmedUpper.startsWith('1') || trimmedUpper.startsWith('N'))) {
    return {
      status: 'unsupported',
      rawSymbology: 'Code 39 (Back of CAC)',
      errorMessage:
        'Back linear barcode (Code 39) detected! The back barcode only encodes DoD ID/EDIPI without names. Please scan the PDF417 2D barcode on the FRONT of the CAC, insert/tap your CAC in a Smart Card reader, or tap Manual Entry below.',
    };
  }

  // 4. Safe rejection for unrecognized formats (Do NOT guess or infer names from unverified text)
  return {
    status: 'unsupported',
    errorMessage:
      'Barcode format not recognized as a verified ID barcode. Scan the front PDF417 2D barcode on a DoD CAC, the back PDF417 2D barcode on a Driver’s License / State ID, or use manual entry.',
  };
}

/**
 * Synthetic Demo Barcode Parser
 * Clearly distinguished from real CAC parsing.
 * Format prefix: "SYNTHETIC:CAC:" or "SYNTHETIC_FIXED_89:"
 */
export function parseSyntheticBarcode(payload: string): BarcodeParseResult {
  if (!payload || typeof payload !== 'string') {
    return { status: 'malformed', errorMessage: 'Empty synthetic payload' };
  }

  if (payload.length > MAX_BARCODE_PAYLOAD_LENGTH) {
    return { status: 'oversized', errorMessage: 'Payload exceeds maximum size' };
  }

  const trimmed = payload.trim();

  // 1. Check for SYNTHETIC:CAC: prefix (Name-only extraction)
  if (trimmed.startsWith('SYNTHETIC:CAC:')) {
    // Format: SYNTHETIC:CAC:LAST:FIRST:MI[:IGNORED]
    const parts = trimmed.split(':');
    const last = parts[2] || '';
    const first = parts[3] || '';
    const mi = parts[4] || '';

    const displayName = formatDisplayName(first, last, mi);
    return {
      status: 'success',
      displayName: displayName || 'SYNTHETIC ATTENDEE',
      isSynthetic: true,
      rawSymbology: 'SYNTHETIC_DEMO_CODE',
    };
  }

  // 2. Check for synthetic fixed-width 89-char fixture
  if (trimmed.startsWith('SYNTHETIC_FIXED_89:')) {
    const rawFixed = trimmed.replace('SYNTHETIC_FIXED_89:', '');
    const result = parseRealCacBarcode(rawFixed);
    return {
      ...result,
      isSynthetic: true,
    };
  }

  return {
    status: 'unsupported',
    errorMessage: 'Barcode format not supported—use manual entry',
  };
}

/**
 * Unified Parser Dispatcher
 * Rejects oversized inputs, dispatches verified real vs synthetic parser.
 * Discards raw payload immediately after parsing.
 */
export function parseBarcodePayload(rawPayload: string): BarcodeParseResult {
  if (!rawPayload || typeof rawPayload !== 'string') {
    return { status: 'malformed', errorMessage: 'Empty or invalid barcode payload' };
  }

  if (rawPayload.length > MAX_BARCODE_PAYLOAD_LENGTH) {
    return {
      status: 'oversized',
      errorMessage: `Payload rejected: size ${rawPayload.length} exceeds maximum allowed limit.`,
    };
  }

  // If payload matches synthetic demo prefix (even when wrapped with CR/LF or Caps-Lock inverted)
  const trimmedStart = rawPayload.trimStart();
  const upperStart = trimmedStart.toUpperCase();
  if (upperStart.startsWith('SYNTHETIC:') || upperStart.startsWith('SYNTHETIC_FIXED_89:')) {
    const normalizedSynthetic = upperStart.startsWith('SYNTHETIC_FIXED_89:')
      ? `SYNTHETIC_FIXED_89:${trimmedStart.slice('SYNTHETIC_FIXED_89:'.length)}`
      : `SYNTHETIC:CAC:${trimmedStart.slice('SYNTHETIC:CAC:'.length)}`;
    return parseSyntheticBarcode(normalizedSynthetic);
  }

  // Otherwise, attempt verified real CAC parser
  return parseRealCacBarcode(rawPayload);
}

/**
 * Helper to generate valid synthetic 89-character fixture for testing/demo
 * Matches DoD ID Bar Code SDK Formats v7.5.0 layout exactly.
 */
export function createSyntheticCac89String(
  first: string,
  last: string,
  mi: string = 'A',
  branchCode: string = 'A'
): string {
  // Offset 0 (1 char): Version 'N'
  const version = 'N';
  // Offset 1..6 (6 chars): PDI
  const pdi = '123456';
  // Offset 7 (1 char): PDT
  const pdt = 'D';
  // Offset 8..14 (7 chars): Base-32 EDIPI
  const edipi = '1234567';
  // Offset 15..34 (20 chars): First Name padded with spaces
  const fnPadded = first.toUpperCase().padEnd(20, ' ').substring(0, 20);
  // Offset 35..60 (26 chars): Last Name padded with spaces
  const lnPadded = last.toUpperCase().padEnd(26, ' ').substring(0, 26);
  // Offset 61..74 (14 chars): DOB and Category filler
  const filler1 = '00000000000000';
  // Offset 75 (1 char): Branch code ('A', 'C', 'D', 'F', 'M', 'N')
  const branch = (branchCode || 'A').toUpperCase().charAt(0);
  // Offset 76..87 (12 chars): Card filler
  const filler2 = '000000000000';
  // Offset 88 (1 char): Middle Initial (89th char)
  const middleInitial = (mi || ' ').toUpperCase().charAt(0);

  return `${version}${pdi}${pdt}${edipi}${fnPadded}${lnPadded}${filler1}${branch}${filler2}${middleInitial}`;
}
