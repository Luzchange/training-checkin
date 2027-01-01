param(
  [ValidateSet("probe", "watch")]
  [string]$Mode = "watch",
  [string]$ReaderFilter = ""
)

$ErrorActionPreference = "Stop"

$csharpCode = @'
using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Runtime.InteropServices;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

namespace JmasPcscNfc
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct SCARD_READERSTATE
    {
        public string szReader;
        public IntPtr pvUserData;
        public uint dwCurrentState;
        public uint dwEventState;
        public uint cbAtr;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 36)]
        public byte[] rgbAtr;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct SCARD_IO_REQUEST
    {
        public uint dwProtocol;
        public uint cbPciLength;
    }

    public static class NativeWinSCard
    {
        public const uint SCARD_SCOPE_USER = 0;
        public const uint SCARD_SHARE_SHARED = 2;
        public const uint SCARD_PROTOCOL_T0 = 0x00000001;
        public const uint SCARD_PROTOCOL_T1 = 0x00000002;
        public const uint SCARD_LEAVE_CARD = 0;

        public const uint SCARD_STATE_UNAWARE = 0x00000000;
        public const uint SCARD_STATE_CHANGED = 0x00000002;
        public const uint SCARD_STATE_EMPTY = 0x00000010;
        public const uint SCARD_STATE_PRESENT = 0x00000020;
        public const uint SCARD_STATE_MUTE = 0x00000200;

        public const uint SCARD_S_SUCCESS = 0x00000000;
        public const uint SCARD_E_TIMEOUT = 0x8010000A;
        public const uint SCARD_E_SHARING_VIOLATION = 0x8010000B;
        public const uint SCARD_E_NO_SMARTCARD = 0x8010000C;
        public const uint SCARD_E_NOT_READY = 0x80100010;
        public const uint SCARD_E_NO_READERS_AVAILABLE = 0x8010002E;
        public const uint SCARD_E_NO_SERVICE = 0x8010001D;
        public const uint SCARD_E_SERVICE_STOPPED = 0x8010001E;
        public const uint SCARD_W_UNRESPONSIVE_CARD = 0x80100066;
        public const uint SCARD_W_UNPOWERED_CARD = 0x80100067;
        public const uint SCARD_W_RESET_CARD = 0x80100068;
        public const uint SCARD_W_REMOVED_CARD = 0x80100069;

        [DllImport("winscard.dll")]
        public static extern uint SCardEstablishContext(uint dwScope, IntPtr pvReserved1, IntPtr pvReserved2, out IntPtr phContext);

        [DllImport("winscard.dll")]
        public static extern uint SCardReleaseContext(IntPtr hContext);

        [DllImport("winscard.dll", CharSet = CharSet.Unicode)]
        public static extern uint SCardListReaders(IntPtr hContext, string mszGroups, byte[] mszReaders, ref uint pcchReaders);

        [DllImport("winscard.dll", CharSet = CharSet.Unicode)]
        public static extern uint SCardGetStatusChange(IntPtr hContext, uint dwTimeout, [In, Out] SCARD_READERSTATE[] rgReaderStates, uint cReaders);

        [DllImport("winscard.dll", CharSet = CharSet.Unicode)]
        public static extern uint SCardConnect(IntPtr hContext, string szReader, uint dwShareMode, uint dwPreferredProtocols, out IntPtr phCard, out uint pdwActiveProtocol);

        [DllImport("winscard.dll")]
        public static extern uint SCardReconnect(IntPtr hCard, uint dwShareMode, uint dwPreferredProtocols, uint dwInitialization, out uint pdwActiveProtocol);

        [DllImport("winscard.dll")]
        public static extern uint SCardDisconnect(IntPtr hCard, uint dwDisposition);

        [DllImport("winscard.dll")]
        public static extern uint SCardTransmit(IntPtr hCard, ref SCARD_IO_REQUEST pioSendPci, byte[] pbSendBuffer, uint cbSendLength, IntPtr pioRecvPci, [Out] byte[] pbRecvBuffer, ref uint pcbRecvLength);
    }

    public static class Runner
    {
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

        private static void Emit(object obj)
        {
            Console.Out.WriteLine(Json.Serialize(obj));
            Console.Out.Flush();
        }

        public static List<string> ListReaders(IntPtr ctx, out uint lastErr)
        {
            var result = new List<string>();
            uint cch = 0;
            lastErr = NativeWinSCard.SCardListReaders(ctx, null, null, ref cch);
            if (lastErr != NativeWinSCard.SCARD_S_SUCCESS || cch == 0)
            {
                return result;
            }
            byte[] buf = new byte[cch * 2];
            lastErr = NativeWinSCard.SCardListReaders(ctx, null, buf, ref cch);
            if (lastErr != NativeWinSCard.SCARD_S_SUCCESS)
            {
                return result;
            }
            string multi = Encoding.Unicode.GetString(buf, 0, (int)cch * 2);
            foreach (var part in multi.Split('\0'))
            {
                if (!string.IsNullOrWhiteSpace(part))
                {
                    result.Add(part.Trim());
                }
            }
            return result;
        }

        private static bool IsContactlessName(string name)
        {
            string l = (name ?? "").ToLowerInvariant();
            return l.Contains("nfc") || l.Contains("contactless") || l.Contains("picc") ||
                   l.Contains("nxp") || l.Contains("pn54") || l.Contains("pn71") ||
                   (l.Contains("identiv") && (l.Contains("cl") || l.Contains("rf"))) ||
                   l.Contains("cl ") || l.EndsWith(" cl") || l.Contains("acr122");
        }

        private static Dictionary<string, object> BuildReaderInfo(string name, bool present)
        {
            return new Dictionary<string, object>
            {
                { "name", name },
                { "isContactless", IsContactlessName(name) },
                { "cardPresent", present }
            };
        }

        private static byte[] BuildIsoApdu(uint protocol, byte cla, byte ins, byte p1, byte p2, byte[] data, bool expectResponse, int explicitLe)
        {
            bool isT0 = (protocol & NativeWinSCard.SCARD_PROTOCOL_T0) != 0;
            if (data != null && data.Length > 0)
            {
                // CRITICAL T=0 FIX: ISO 7816-4 T=0 TPDUs MUST NOT include both Lc data AND a trailing Le byte (Case 4S).
                // On T=0 contact CAC cards, Case 3S (without trailing Le) returns SW=61 xx, which GET RESPONSE then reads.
                if (isT0 || !expectResponse)
                {
                    byte[] case3 = new byte[5 + data.Length];
                    case3[0] = cla;
                    case3[1] = ins;
                    case3[2] = p1;
                    case3[3] = p2;
                    case3[4] = (byte)data.Length;
                    Buffer.BlockCopy(data, 0, case3, 5, data.Length);
                    return case3;
                }
                else
                {
                    byte[] case4 = new byte[6 + data.Length];
                    case4[0] = cla;
                    case4[1] = ins;
                    case4[2] = p1;
                    case4[3] = p2;
                    case4[4] = (byte)data.Length;
                    Buffer.BlockCopy(data, 0, case4, 5, data.Length);
                    case4[5 + data.Length] = (byte)(explicitLe >= 0 ? explicitLe : 0x00);
                    return case4;
                }
            }

            if (expectResponse)
            {
                return new byte[] { cla, ins, p1, p2, (byte)(explicitLe >= 0 ? explicitLe : 0x00) };
            }

            return new byte[] { cla, ins, p1, p2 };
        }

        private static byte[] SendApduWithChaining(IntPtr hCard, ref uint protocol, byte cla, byte ins, byte p1, byte p2, byte[] data, bool expectResponse, out byte sw1, out byte sw2)
        {
            sw1 = 0;
            sw2 = 0;

            var output = new MemoryStream();
            byte[] cmd = BuildIsoApdu(protocol, cla, ins, p1, p2, data, expectResponse, -1);
            int guard = 0;
            bool retriedCase3 = false;

            while (guard++ < 64)
            {
                var pio = new SCARD_IO_REQUEST
                {
                    dwProtocol = protocol,
                    cbPciLength = (uint)Marshal.SizeOf(typeof(SCARD_IO_REQUEST))
                };

                byte[] recv = new byte[4096];
                uint recvLen = (uint)recv.Length;
                uint rc = NativeWinSCard.SCardTransmit(hCard, ref pio, cmd, (uint)cmd.Length, IntPtr.Zero, recv, ref recvLen);

                // If Windows CertPropSvc reset the CAC mid-read, reconnect transparently and retry
                if (rc == NativeWinSCard.SCARD_W_RESET_CARD)
                {
                    uint newProto = 0;
                    uint reconRc = NativeWinSCard.SCardReconnect(
                        hCard,
                        NativeWinSCard.SCARD_SHARE_SHARED,
                        NativeWinSCard.SCARD_PROTOCOL_T0 | NativeWinSCard.SCARD_PROTOCOL_T1,
                        NativeWinSCard.SCARD_LEAVE_CARD,
                        out newProto
                    );
                    if (reconRc == NativeWinSCard.SCARD_S_SUCCESS && newProto != 0)
                    {
                        protocol = newProto;
                        cmd = BuildIsoApdu(protocol, cla, ins, p1, p2, data, expectResponse, -1);
                        continue;
                    }
                    return null;
                }

                if (rc != NativeWinSCard.SCARD_S_SUCCESS || recvLen < 2)
                {
                    // Fallback: if a T=1 reader/driver rejected Case 4S trailing Le, retry once as Case 3S
                    if (!retriedCase3 && data != null && data.Length > 0 && cmd.Length == 6 + data.Length)
                    {
                        retriedCase3 = true;
                        byte[] case3 = new byte[5 + data.Length];
                        Buffer.BlockCopy(cmd, 0, case3, 0, 5 + data.Length);
                        cmd = case3;
                        continue;
                    }
                    return null;
                }

                sw1 = recv[recvLen - 2];
                sw2 = recv[recvLen - 1];

                // SW1=0x6C: Card specifies exact Le required in SW2 — re-issue immediately with Le=SW2
                if (sw1 == 0x6C && cmd.Length >= 5)
                {
                    byte[] retryCmd = (byte[])cmd.Clone();
                    retryCmd[retryCmd.Length - 1] = sw2;
                    cmd = retryCmd;
                    continue;
                }

                // SW=67 00 (Wrong length) on Case 4S -> retry once as Case 3S without trailing Le
                if (sw1 == 0x67 && sw2 == 0x00 && !retriedCase3 && data != null && data.Length > 0 && cmd.Length == 6 + data.Length)
                {
                    retriedCase3 = true;
                    byte[] case3 = new byte[5 + data.Length];
                    Buffer.BlockCopy(cmd, 0, case3, 0, 5 + data.Length);
                    cmd = case3;
                    continue;
                }

                if (recvLen > 2)
                {
                    output.Write(recv, 0, (int)recvLen - 2);
                }

                if (sw1 == 0x61)
                {
                    // ISO 7816-4 GET RESPONSE chaining for multi-frame X.509 certificates (256 bytes when sw2 == 0x00)
                    cmd = new byte[] { 0x00, 0xC0, 0x00, 0x00, sw2 };
                    continue;
                }
                break;
            }

            return output.ToArray();
        }

        private static bool TryReadBerTlv(byte[] data, int offset, out int tag, out int valOffset, out int valLen, out int nextOffset)
        {
            tag = 0; valOffset = 0; valLen = 0; nextOffset = data.Length;
            if (data == null || offset >= data.Length) return false;

            int i = offset;
            tag = data[i++];
            if ((tag & 0x1F) == 0x1F)
            {
                if (i >= data.Length) return false;
                tag = (tag << 8) | data[i++];
                while ((data[i - 1] & 0x80) != 0 && i < data.Length)
                {
                    tag = (tag << 8) | data[i++];
                }
            }

            if (i >= data.Length) return false;
            int lenByte = data[i++];
            if ((lenByte & 0x80) == 0)
            {
                valLen = lenByte;
            }
            else
            {
                int numBytes = lenByte & 0x7F;
                if (numBytes == 0 || numBytes > 4 || i + numBytes > data.Length) return false;
                valLen = 0;
                for (int k = 0; k < numBytes; k++)
                {
                    valLen = (valLen << 8) | data[i++];
                }
            }

            if (i + valLen > data.Length) return false;
            valOffset = i;
            nextOffset = i + valLen;
            return true;
        }

        private static byte[] ExtractPivCertificateDer(byte[] tlvResponse)
        {
            if (tlvResponse == null || tlvResponse.Length < 4) return null;

            int outerTag, outerVal, outerLen, outerNext;
            int scanStart = 0;
            int scanEnd = tlvResponse.Length;

            if (TryReadBerTlv(tlvResponse, 0, out outerTag, out outerVal, out outerLen, out outerNext) && outerTag == 0x53)
            {
                scanStart = outerVal;
                scanEnd = outerVal + outerLen;
            }

            byte[] certBytes = null;
            bool isGzip = false;
            int pos = scanStart;
            while (pos < scanEnd)
            {
                int tag, vOff, vLen, next;
                if (!TryReadBerTlv(tlvResponse, pos, out tag, out vOff, out vLen, out next)) break;
                if (tag == 0x70 && vLen > 0)
                {
                    certBytes = new byte[vLen];
                    Buffer.BlockCopy(tlvResponse, vOff, certBytes, 0, vLen);
                }
                else if (tag == 0x71 && vLen >= 1 && (tlvResponse[vOff] & 0x01) != 0)
                {
                    isGzip = true;
                }
                pos = next;
            }

            if (certBytes == null) return null;

            if (isGzip || (certBytes.Length >= 2 && certBytes[0] == 0x1F && certBytes[1] == 0x8B))
            {
                try
                {
                    using (var input = new MemoryStream(certBytes))
                    using (var gzip = new GZipStream(input, CompressionMode.Decompress))
                    using (var outMs = new MemoryStream())
                    {
                        gzip.CopyTo(outMs);
                        return outMs.ToArray();
                    }
                }
                catch
                {
                    return null;
                }
            }

            return certBytes;
        }

        private static string StripEdipiFromCn(string subjectDn)
        {
            if (string.IsNullOrWhiteSpace(subjectDn)) return null;
            var match = Regex.Match(subjectDn, @"(?:^|,\s*)CN\s*=\s*([^,]+)", RegexOptions.IgnoreCase);
            string cn = match.Success ? match.Groups[1].Value.Trim() : subjectDn.Trim();
            if (cn.Length >= 2 && cn.StartsWith("\"") && cn.EndsWith("\""))
            {
                cn = cn.Substring(1, cn.Length - 2).Trim();
            }

            // Strip any purely numeric segments (e.g. 10-digit EDIPI) BEFORE returning over stdout
            if (cn.Contains("."))
            {
                var parts = cn.Split('.');
                var safeParts = new List<string>();
                foreach (var p in parts)
                {
                    string t = p.Trim();
                    if (t.Length > 0 && !Regex.IsMatch(t, @"^\d+$"))
                    {
                        safeParts.Add(t);
                    }
                }
                return string.Join(".", safeParts);
            }

            // Remove trailing numeric identifiers if present
            return Regex.Replace(cn, @"\b\d{6,}\b", "").Trim();
        }

        private static string TryExtractSafeCnFromDer(byte[] rawOrDer)
        {
            if (rawOrDer == null || rawOrDer.Length <= 10) return null;

            byte[] candidate = rawOrDer;
            if (candidate.Length >= 2 && candidate[0] == 0x1F && candidate[1] == 0x8B)
            {
                try
                {
                    using (var input = new MemoryStream(candidate))
                    using (var gzip = new GZipStream(input, CompressionMode.Decompress))
                    using (var outMs = new MemoryStream())
                    {
                        gzip.CopyTo(outMs);
                        candidate = outMs.ToArray();
                    }
                }
                catch
                {
                    return null;
                }
            }

            try
            {
                using (var cert = new X509Certificate2(candidate))
                {
                    string safeCn = StripEdipiFromCn(cert.Subject);
                    if (!string.IsNullOrWhiteSpace(safeCn) && Regex.IsMatch(safeCn, @"[A-Za-z]{2,}"))
                    {
                        return safeCn;
                    }
                }
            }
            catch
            {
                // Ignore invalid DER
            }
            return null;
        }

        private static byte[] ReadGscIsBuffer(IntPtr hCard, ref uint protocol, byte bufferType)
        {
            byte sw1, sw2;
            // GSC-IS READ BUFFER (CLA=0x80, INS=0x52, P1=offsetHi, P2=offsetLo, Lc=0x02, Data=[bufferType, len])
            byte[] lenHdr = SendApduWithChaining(hCard, ref protocol, 0x80, 0x52, 0x00, 0x00, new byte[] { bufferType, 0x02 }, false, out sw1, out sw2);
            if (sw1 != 0x90 || sw2 != 0x00 || lenHdr == null || lenHdr.Length < 2)
            {
                return null;
            }

            // GSC-IS 2-byte little-endian length header
            int totalLen = lenHdr[0] | (lenHdr[1] << 8);
            if (totalLen <= 0 || totalLen > 8192)
            {
                return null;
            }

            var buf = new MemoryStream();
            int offset = 2;
            int remaining = totalLen;
            while (remaining > 0)
            {
                int chunk = Math.Min(remaining, 200);
                byte p1 = (byte)((offset >> 8) & 0xFF);
                byte p2 = (byte)(offset & 0xFF);
                byte[] part = SendApduWithChaining(hCard, ref protocol, 0x80, 0x52, p1, p2, new byte[] { bufferType, (byte)chunk }, false, out sw1, out sw2);
                if (sw1 != 0x90 || sw2 != 0x00 || part == null || part.Length == 0)
                {
                    break;
                }
                buf.Write(part, 0, part.Length);
                offset += part.Length;
                remaining -= part.Length;
            }

            return buf.Length == totalLen ? buf.ToArray() : (buf.Length > 0 ? buf.ToArray() : null);
        }

        private static string TryReadLegacyCacPersonOrCert(IntPtr hCard, ref uint protocol)
        {
            byte sw1, sw2;

            // 1. Try CACv2 Person / Demographic Instance Applet (A0 00 00 00 79 02 00 and 02 01)
            byte[][] personAids = new byte[][]
            {
                new byte[] { 0xA0, 0x00, 0x00, 0x00, 0x79, 0x02, 0x00 },
                new byte[] { 0xA0, 0x00, 0x00, 0x00, 0x79, 0x02, 0x01 }
            };

            foreach (var aid in personAids)
            {
                SendApduWithChaining(hCard, ref protocol, 0x00, 0xA4, 0x04, 0x00, aid, true, out sw1, out sw2);
                if (sw1 != 0x90) continue;

                byte[] tBuf = ReadGscIsBuffer(hCard, ref protocol, 0x01);
                byte[] vBuf = ReadGscIsBuffer(hCard, ref protocol, 0x02);
                if (tBuf != null && vBuf != null && tBuf.Length >= 2)
                {
                    string firstName = "";
                    string middleName = "";
                    string lastName = "";
                    int tPos = 0;
                    int vPos = 0;
                    while (tPos + 1 < tBuf.Length && vPos <= vBuf.Length)
                    {
                        byte tag = tBuf[tPos++];
                        int len = tBuf[tPos++];
                        if (tag == 0xFF)
                        {
                            break;
                        }
                        if (vPos + len > vBuf.Length)
                        {
                            break;
                        }
                        // Retain ONLY cardholder name tags (0x01 = First, 0x02 = Middle, 0x03 = Last); skip all PII/EDIPI tags
                        if (len > 0 && (tag == 0x01 || tag == 0x02 || tag == 0x03))
                        {
                            string val = Encoding.ASCII.GetString(vBuf, vPos, len).Trim();
                            if (tag == 0x01) firstName = val;
                            else if (tag == 0x02) middleName = val;
                            else if (tag == 0x03) lastName = val;
                        }
                        vPos += len;
                    }

                    if (!string.IsNullOrWhiteSpace(lastName) && !string.IsNullOrWhiteSpace(firstName))
                    {
                        return !string.IsNullOrWhiteSpace(middleName)
                            ? lastName + "." + firstName + "." + middleName
                            : lastName + "." + firstName;
                    }
                }
            }

            // 2. Try CACv1/v2 PKI Certificate Applets (A0 00 00 00 79 01 00 .. 01 02)
            byte[][] pkiAids = new byte[][]
            {
                new byte[] { 0xA0, 0x00, 0x00, 0x00, 0x79, 0x01, 0x00 },
                new byte[] { 0xA0, 0x00, 0x00, 0x00, 0x79, 0x01, 0x01 },
                new byte[] { 0xA0, 0x00, 0x00, 0x00, 0x79, 0x01, 0x02 }
            };

            foreach (var aid in pkiAids)
            {
                SendApduWithChaining(hCard, ref protocol, 0x00, 0xA4, 0x04, 0x00, aid, true, out sw1, out sw2);
                if (sw1 != 0x90) continue;

                byte[] vBuf = ReadGscIsBuffer(hCard, ref protocol, 0x02);
                if (vBuf != null && vBuf.Length > 10)
                {
                    // V-buffer for CAC PKI applet starts with cert bytes (or 1-byte compression flag + GZIP/DER)
                    string directCn = TryExtractSafeCnFromDer(vBuf);
                    if (!string.IsNullOrWhiteSpace(directCn)) return directCn;

                    if (vBuf.Length > 12)
                    {
                        byte[] shifted = new byte[vBuf.Length - 1];
                        Buffer.BlockCopy(vBuf, 1, shifted, 0, shifted.Length);
                        string shiftedCn = TryExtractSafeCnFromDer(shifted);
                        if (!string.IsNullOrWhiteSpace(shiftedCn)) return shiftedCn;
                    }
                }
            }

            return null;
        }

        private static string TryReadPivCn(IntPtr hCard, ref uint protocol)
        {
            byte sw1, sw2;

            // Try both 9-byte NIST SP 800-73 PIV AID and full 11-byte PIV PIX AID
            byte[][] pivAids = new byte[][]
            {
                new byte[] { 0xA0, 0x00, 0x00, 0x03, 0x08, 0x00, 0x00, 0x10, 0x00 },
                new byte[] { 0xA0, 0x00, 0x00, 0x03, 0x08, 0x00, 0x00, 0x10, 0x00, 0x01, 0x00 }
            };

            bool pivSelected = false;
            foreach (var aid in pivAids)
            {
                SendApduWithChaining(hCard, ref protocol, 0x00, 0xA4, 0x04, 0x00, aid, true, out sw1, out sw2);
                if (sw1 == 0x90 && sw2 == 0x00)
                {
                    pivSelected = true;
                    break;
                }
            }

            if (pivSelected)
            {
                // Try PIN-free Card Auth (5FC101), PIV Auth (5FC105, universal on DoD CACs),
                // Digital Signature (5FC10A), and Key Management (5FC10B)
                byte[][] certTags = new byte[][]
                {
                    new byte[] { 0x5C, 0x03, 0x5F, 0xC1, 0x05 },
                    new byte[] { 0x5C, 0x03, 0x5F, 0xC1, 0x01 },
                    new byte[] { 0x5C, 0x03, 0x5F, 0xC1, 0x0A },
                    new byte[] { 0x5C, 0x03, 0x5F, 0xC1, 0x0B }
                };

                foreach (var tagData in certTags)
                {
                    byte[] resp = SendApduWithChaining(hCard, ref protocol, 0x00, 0xCB, 0x3F, 0xFF, tagData, true, out sw1, out sw2);
                    if (sw1 == 0x90 && sw2 == 0x00 && resp != null && resp.Length > 10)
                    {
                        byte[] der = ExtractPivCertificateDer(resp);
                        string safeCn = TryExtractSafeCnFromDer(der);
                        if (!string.IsNullOrWhiteSpace(safeCn))
                        {
                            return safeCn;
                        }
                    }
                }
            }

            // Fallback for older / contact-only DoD CACv1/CACv2 demographic & PKI applets
            return TryReadLegacyCacPersonOrCert(hCard, ref protocol);
        }

        private static string ParseNdefTextMessage(byte[] ndef)
        {
            if (ndef == null || ndef.Length < 4) return null;
            int i = 0;
            while (i + 3 <= ndef.Length)
            {
                byte header = ndef[i];
                bool sr = (header & 0x10) != 0;
                bool il = (header & 0x08) != 0;
                int tnf = header & 0x07;
                int typeLen = ndef[i + 1];
                int payloadLen;
                int headerLen;

                if (sr)
                {
                    if (i + 3 > ndef.Length) break;
                    payloadLen = ndef[i + 2];
                    int idLen = il && (i + 3 < ndef.Length) ? ndef[i + 3] : 0;
                    headerLen = 3 + (il ? 1 : 0);
                    int typeOff = i + headerLen;
                    int payOff = typeOff + typeLen + idLen;
                    if (payOff + payloadLen > ndef.Length) break;

                    if (tnf == 0x01 && typeLen == 1 && ndef[typeOff] == (byte)'T' && payloadLen >= 1)
                    {
                        byte status = ndef[payOff];
                        bool utf16 = (status & 0x80) != 0;
                        int langLen = status & 0x3F;
                        int txtOff = payOff + 1 + langLen;
                        int txtLen = payloadLen - 1 - langLen;
                        if (txtLen > 0 && txtOff + txtLen <= ndef.Length)
                        {
                            var enc = utf16 ? Encoding.Unicode : Encoding.UTF8;
                            return enc.GetString(ndef, txtOff, txtLen).Trim();
                        }
                    }
                    i = payOff + payloadLen;
                }
                else
                {
                    if (i + 6 > ndef.Length) break;
                    payloadLen = (ndef[i + 2] << 24) | (ndef[i + 3] << 16) | (ndef[i + 4] << 8) | ndef[i + 5];
                    int idLen = il && (i + 6 < ndef.Length) ? ndef[i + 6] : 0;
                    headerLen = 6 + (il ? 1 : 0);
                    int typeOff = i + headerLen;
                    int payOff = typeOff + typeLen + idLen;
                    if (payloadLen < 0 || payOff + payloadLen > ndef.Length) break;

                    if (tnf == 0x01 && typeLen == 1 && ndef[typeOff] == (byte)'T' && payloadLen >= 1)
                    {
                        byte status = ndef[payOff];
                        bool utf16 = (status & 0x80) != 0;
                        int langLen = status & 0x3F;
                        int txtOff = payOff + 1 + langLen;
                        int txtLen = payloadLen - 1 - langLen;
                        if (txtLen > 0 && txtOff + txtLen <= ndef.Length)
                        {
                            var enc = utf16 ? Encoding.Unicode : Encoding.UTF8;
                            return enc.GetString(ndef, txtOff, txtLen).Trim();
                        }
                    }
                    i = payOff + payloadLen;
                }

                if ((header & 0x40) != 0) break; // ME flag
            }
            return null;
        }

        private static string TryReadNdefText(IntPtr hCard, ref uint protocol)
        {
            byte sw1, sw2;
            // Select NFC Forum Type 4 NDEF Application AID: D2 76 00 00 85 01 01
            byte[] ndefAid = new byte[] { 0xD2, 0x76, 0x00, 0x00, 0x85, 0x01, 0x01 };
            SendApduWithChaining(hCard, ref protocol, 0x00, 0xA4, 0x04, 0x00, ndefAid, true, out sw1, out sw2);
            if (sw1 != 0x90 || sw2 != 0x00) return null;

            // Default NDEF File ID E1 04
            SendApduWithChaining(hCard, ref protocol, 0x00, 0xA4, 0x00, 0x0C, new byte[] { 0xE1, 0x04 }, false, out sw1, out sw2);
            if (sw1 != 0x90 || sw2 != 0x00) return null;

            // Read 2-byte NLEN
            byte[] nlenResp = SendApduWithChaining(hCard, ref protocol, 0x00, 0xB0, 0x00, 0x00, null, true, out sw1, out sw2);
            if (sw1 == 0x6C || nlenResp == null || nlenResp.Length < 2)
            {
                // Request exact 2 bytes
                byte[] exact2 = new byte[] { 0x00, 0xB0, 0x00, 0x00, 0x02 };
                var pio = new SCARD_IO_REQUEST { dwProtocol = protocol, cbPciLength = (uint)Marshal.SizeOf(typeof(SCARD_IO_REQUEST)) };
                byte[] recv = new byte[16];
                uint recvLen = (uint)recv.Length;
                if (NativeWinSCard.SCardTransmit(hCard, ref pio, exact2, (uint)exact2.Length, IntPtr.Zero, recv, ref recvLen) == NativeWinSCard.SCARD_S_SUCCESS && recvLen >= 4)
                {
                    sw1 = recv[recvLen - 2];
                    sw2 = recv[recvLen - 1];
                    nlenResp = new byte[] { recv[0], recv[1] };
                }
            }
            if (sw1 != 0x90 || sw2 != 0x00 || nlenResp == null || nlenResp.Length < 2) return null;

            int nlen = (nlenResp[0] << 8) | nlenResp[1];
            if (nlen <= 0 || nlen > 2048) return null;

            var ndefBuf = new MemoryStream();
            int offset = 2;
            int remaining = nlen;
            while (remaining > 0)
            {
                int chunk = Math.Min(remaining, 200);
                var pio = new SCARD_IO_REQUEST { dwProtocol = protocol, cbPciLength = (uint)Marshal.SizeOf(typeof(SCARD_IO_REQUEST)) };
                byte[] readApdu = new byte[] { 0x00, 0xB0, (byte)((offset >> 8) & 0xFF), (byte)(offset & 0xFF), (byte)chunk };
                byte[] recv = new byte[260];
                uint recvLen = (uint)recv.Length;
                uint rc = NativeWinSCard.SCardTransmit(hCard, ref pio, readApdu, (uint)readApdu.Length, IntPtr.Zero, recv, ref recvLen);
                if (rc != NativeWinSCard.SCARD_S_SUCCESS || recvLen <= 2) break;
                sw1 = recv[recvLen - 2];
                sw2 = recv[recvLen - 1];
                if (sw1 != 0x90 || sw2 != 0x00) break;
                int got = (int)recvLen - 2;
                ndefBuf.Write(recv, 0, got);
                offset += got;
                remaining -= got;
            }

            return ParseNdefTextMessage(ndefBuf.ToArray());
        }

        private static HashSet<string> SnapshotPersonalStoreThumbprints()
        {
            var set = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            try
            {
                using (var store = new X509Store(StoreName.My, StoreLocation.CurrentUser))
                {
                    store.Open(OpenFlags.ReadOnly | OpenFlags.OpenExistingOnly);
                    foreach (var cert in store.Certificates)
                    {
                        if (!string.IsNullOrEmpty(cert.Thumbprint))
                        {
                            set.Add(cert.Thumbprint);
                        }
                    }
                }
            }
            catch
            {
                // Ignore store access issues
            }
            return set;
        }

        private static string TryReadNewlyPropagatedWindowsSmartCardCn(HashSet<string> baselineThumbprints)
        {
            if (baselineThumbprints == null) return null;
            try
            {
                using (var store = new X509Store(StoreName.My, StoreLocation.CurrentUser))
                {
                    store.Open(OpenFlags.ReadOnly | OpenFlags.OpenExistingOnly);
                    foreach (var cert in store.Certificates)
                    {
                        if (string.IsNullOrEmpty(cert.Thumbprint) || baselineThumbprints.Contains(cert.Thumbprint))
                        {
                            continue;
                        }
                        // Match DoD PKI / Federal PIV certificate newly propagated by Windows CertPropSvc on this insertion
                        string issuer = cert.Issuer ?? "";
                        string subject = cert.Subject ?? "";
                        bool looksLikeDodOrPiv =
                            issuer.IndexOf("DOD", StringComparison.OrdinalIgnoreCase) >= 0 ||
                            issuer.IndexOf("U.S. Government", StringComparison.OrdinalIgnoreCase) >= 0 ||
                            Regex.IsMatch(subject, @"CN\s*=\s*[A-Za-z'\-]+\.[A-Za-z'\-]+.*?\.\d{8,12}", RegexOptions.IgnoreCase);
                        if (looksLikeDodOrPiv)
                        {
                            string safeCn = StripEdipiFromCn(subject);
                            if (!string.IsNullOrWhiteSpace(safeCn))
                            {
                                return safeCn;
                            }
                        }
                    }
                }
            }
            catch
            {
                // Ignore store read errors
            }
            return null;
        }

        private static bool ReadTappedCard(IntPtr ctx, string readerName, HashSet<string> baselineThumbprints)
        {
            // Retry loop handles Windows CertPropSvc / Smart Card Minidriver exclusive lock
            // during the first 200-1500ms right after a CAC is inserted into a USB/contact slot.
            int[] backoffMs = new int[] { 0, 180, 260, 350, 450, 550, 650 };
            uint lastConnectRc = NativeWinSCard.SCARD_S_SUCCESS;

            for (int attempt = 0; attempt < backoffMs.Length; attempt++)
            {
                if (backoffMs[attempt] > 0)
                {
                    Thread.Sleep(backoffMs[attempt]);
                }

                IntPtr hCard = IntPtr.Zero;
                uint protocol = 0;
                uint rc = NativeWinSCard.SCardConnect(
                    ctx,
                    readerName,
                    NativeWinSCard.SCARD_SHARE_SHARED,
                    NativeWinSCard.SCARD_PROTOCOL_T0 | NativeWinSCard.SCARD_PROTOCOL_T1,
                    out hCard,
                    out protocol
                );
                lastConnectRc = rc;

                if (rc == NativeWinSCard.SCARD_W_REMOVED_CARD || rc == NativeWinSCard.SCARD_E_NO_SMARTCARD)
                {
                    // Card was pulled back out before settle completed; allow immediate re-detection on next insert
                    return false;
                }

                if (rc != NativeWinSCard.SCARD_S_SUCCESS || hCard == IntPtr.Zero)
                {
                    bool transient =
                        rc == NativeWinSCard.SCARD_E_SHARING_VIOLATION ||
                        rc == NativeWinSCard.SCARD_W_RESET_CARD ||
                        rc == NativeWinSCard.SCARD_W_UNPOWERED_CARD ||
                        rc == NativeWinSCard.SCARD_E_NOT_READY;
                    if (transient)
                    {
                        continue;
                    }
                    break;
                }

                try
                {
                    string pivCn = TryReadPivCn(hCard, ref protocol);
                    if (!string.IsNullOrWhiteSpace(pivCn))
                    {
                        Emit(new Dictionary<string, object>
                        {
                            { "type", "card" },
                            { "kind", "piv_cn" },
                            { "readerName", readerName },
                            { "subjectCn", pivCn },
                            { "cardType", IsContactlessName(readerName) ? "PIV / CAC (Contactless NFC)" : "PIV / CAC (Contact Smart Card)" },
                            { "receivedAt", DateTime.UtcNow.ToString("o") }
                        });
                        return true;
                    }

                    string ndefText = TryReadNdefText(hCard, ref protocol);
                    if (!string.IsNullOrWhiteSpace(ndefText))
                    {
                        Emit(new Dictionary<string, object>
                        {
                            { "type", "card" },
                            { "kind", "ndef_text" },
                            { "readerName", readerName },
                            { "ndefText", ndefText },
                            { "cardType", "NFC Forum Type 4 (NDEF)" },
                            { "receivedAt", DateTime.UtcNow.ToString("o") }
                        });
                        return true;
                    }
                }
                finally
                {
                    NativeWinSCard.SCardDisconnect(hCard, NativeWinSCard.SCARD_LEAVE_CARD);
                }

                // Check if Windows CertPropSvc just propagated the CAC certificate while holding its own session
                string propagatedCn = TryReadNewlyPropagatedWindowsSmartCardCn(baselineThumbprints);
                if (!string.IsNullOrWhiteSpace(propagatedCn))
                {
                    Emit(new Dictionary<string, object>
                    {
                        { "type", "card" },
                        { "kind", "piv_cn" },
                        { "readerName", readerName },
                        { "subjectCn", propagatedCn },
                        { "cardType", "PIV / CAC (Windows Smart Card)" },
                        { "receivedAt", DateTime.UtcNow.ToString("o") }
                    });
                    return true;
                }

                // Connected cleanly and queried card applets, no need to retry SCardConnect further
                Emit(new Dictionary<string, object>
                {
                    { "type", "card" },
                    { "kind", "unsupported_card" },
                    { "readerName", readerName },
                    { "cardType", IsContactlessName(readerName) ? "Contactless Card (No PIN-Free Name)" : "Smart Card (No Readable CAC/PIV Profile)" },
                    { "errorMessage", "Card detected on " + readerName + ", but no PIN-free PIV/CAC certificate or NDEF name was exposed. If using contactless NFC on a contact-only CAC, insert the CAC chip into a USB smart card slot or scan the front PDF417 barcode." },
                    { "receivedAt", DateTime.UtcNow.ToString("o") }
                });
                return true;
            }

            // Even if exclusive middleware blocked SCardConnect across all retries, check Windows CertPropSvc propagation!
            string fallbackCn = TryReadNewlyPropagatedWindowsSmartCardCn(baselineThumbprints);
            if (!string.IsNullOrWhiteSpace(fallbackCn))
            {
                Emit(new Dictionary<string, object>
                {
                    { "type", "card" },
                    { "kind", "piv_cn" },
                    { "readerName", readerName },
                    { "subjectCn", fallbackCn },
                    { "cardType", "PIV / CAC (Windows Smart Card)" },
                    { "receivedAt", DateTime.UtcNow.ToString("o") }
                });
                return true;
            }

            string errDetail = lastConnectRc == NativeWinSCard.SCARD_W_UNRESPONSIVE_CARD
                ? "Smart card inserted in " + readerName + ", but the chip did not respond. Ensure the gold CAC chip is facing the reader contacts and fully seated, or scan the front PDF417 barcode."
                : lastConnectRc == NativeWinSCard.SCARD_E_SHARING_VIOLATION
                    ? "CAC detected in " + readerName + ", but another security application holds exclusive lock on the card. Close competing smart card utilities or scan the front PDF417 barcode."
                    : "Unable to communicate with smart card in " + readerName + " (0x" + lastConnectRc.ToString("X8") + "). Re-seat the CAC or scan the front PDF417 barcode.";

            Emit(new Dictionary<string, object>
            {
                { "type", "card" },
                { "kind", "unsupported_card" },
                { "readerName", readerName },
                { "cardType", "Smart Card Reader Diagnostic" },
                { "errorMessage", errDetail },
                { "receivedAt", DateTime.UtcNow.ToString("o") }
            });
            return true;
        }

        public static int Run(string mode, string readerFilter)
        {
            IntPtr ctx = IntPtr.Zero;
            uint rc = NativeWinSCard.SCardEstablishContext(NativeWinSCard.SCARD_SCOPE_USER, IntPtr.Zero, IntPtr.Zero, out ctx);
            if (rc != NativeWinSCard.SCARD_S_SUCCESS)
            {
                Emit(new Dictionary<string, object>
                {
                    { "type", "status" },
                    { "state", "unavailable" },
                    { "readers", new object[0] },
                    { "message", "Windows Smart Card service (SCardSvr) is not running or unavailable (0x" + rc.ToString("X8") + "). Ensure the Windows Smart Card service is enabled." }
                });
                return 0;
            }

            try
            {
                if (mode == "probe")
                {
                    uint listErr;
                    var names = ListReaders(ctx, out listErr);
                    var list = new List<object>();
                    foreach (var n in names) list.Add(BuildReaderInfo(n, false));
                    Emit(new Dictionary<string, object>
                    {
                        { "type", "readers" },
                        { "readers", list },
                        { "message", names.Count > 0 ? "Detected " + names.Count + " PC/SC reader(s)." : "No PC/SC NFC or Smart Card readers detected." }
                    });
                    return 0;
                }

                var presentMap = new Dictionary<string, bool>(StringComparer.OrdinalIgnoreCase);
                var knownStates = new Dictionary<string, uint>(StringComparer.OrdinalIgnoreCase);
                var muteNotifiedMap = new Dictionary<string, bool>(StringComparer.OrdinalIgnoreCase);
                HashSet<string> baselineThumbprints = SnapshotPersonalStoreThumbprints();
                string lastReadersKey = null;

                while (true)
                {
                    uint listErr;
                    var allReaders = ListReaders(ctx, out listErr);
                    var activeReaders = new List<string>();
                    foreach (var r in allReaders)
                    {
                        if (string.IsNullOrWhiteSpace(readerFilter) || string.Equals(r, readerFilter, StringComparison.OrdinalIgnoreCase))
                        {
                            activeReaders.Add(r);
                        }
                    }

                    string readersKey = string.Join("|", allReaders);
                    if (readersKey != lastReadersKey)
                    {
                        lastReadersKey = readersKey;
                        var infoList = new List<object>();
                        foreach (var r in allReaders)
                        {
                            bool p = presentMap.ContainsKey(r) && presentMap[r];
                            infoList.Add(BuildReaderInfo(r, p));
                        }
                        Emit(new Dictionary<string, object>
                        {
                            { "type", "readers" },
                            { "readers", infoList },
                            { "message", allReaders.Count > 0 ? "Listening on " + activeReaders.Count + " PC/SC CAC/NFC Smart Card reader(s)." : "Waiting for USB CAC Smart Card reader or NFC reader..." }
                        });
                    }

                    if (activeReaders.Count == 0)
                    {
                        Thread.Sleep(1500);
                        continue;
                    }

                    var states = new SCARD_READERSTATE[activeReaders.Count];
                    for (int i = 0; i < activeReaders.Count; i++)
                    {
                        string rName = activeReaders[i];
                        uint prevState = knownStates.ContainsKey(rName) ? knownStates[rName] : NativeWinSCard.SCARD_STATE_UNAWARE;
                        states[i] = new SCARD_READERSTATE
                        {
                            szReader = rName,
                            dwCurrentState = prevState,
                            rgbAtr = new byte[36]
                        };
                    }

                    uint waitRc = NativeWinSCard.SCardGetStatusChange(ctx, 1000, states, (uint)states.Length);
                    if (waitRc == NativeWinSCard.SCARD_E_TIMEOUT)
                    {
                        continue;
                    }
                    if (waitRc != NativeWinSCard.SCARD_S_SUCCESS)
                    {
                        // Reset cached reader states if reader topology changed
                        knownStates.Clear();
                        Thread.Sleep(800);
                        continue;
                    }

                    for (int i = 0; i < states.Length; i++)
                    {
                        string rName = states[i].szReader;
                        knownStates[rName] = states[i].dwEventState & ~NativeWinSCard.SCARD_STATE_CHANGED;

                        bool rawPresent = (states[i].dwEventState & NativeWinSCard.SCARD_STATE_PRESENT) != 0;
                        bool isMute = (states[i].dwEventState & NativeWinSCard.SCARD_STATE_MUTE) != 0;
                        bool nowPresent = rawPresent && !isMute;
                        bool wasPresent = presentMap.ContainsKey(rName) && presentMap[rName];

                        if (nowPresent && !wasPresent)
                        {
                            muteNotifiedMap[rName] = false;
                            bool handled = ReadTappedCard(ctx, rName, baselineThumbprints);
                            if (handled)
                            {
                                presentMap[rName] = true;
                            }
                            else
                            {
                                // Allow next status poll to retry if card was still settling
                                knownStates[rName] = NativeWinSCard.SCARD_STATE_UNAWARE;
                            }
                        }
                        else if (rawPresent && isMute && !(muteNotifiedMap.ContainsKey(rName) && muteNotifiedMap[rName]))
                        {
                            // Wait briefly to confirm card isn't still sliding into the slot before warning about mute/upside-down chip
                            Thread.Sleep(450);
                            var verify = new SCARD_READERSTATE[]
                            {
                                new SCARD_READERSTATE { szReader = rName, dwCurrentState = NativeWinSCard.SCARD_STATE_UNAWARE, rgbAtr = new byte[36] }
                            };
                            if (NativeWinSCard.SCardGetStatusChange(ctx, 250, verify, 1) == NativeWinSCard.SCARD_S_SUCCESS)
                            {
                                bool stillPresent = (verify[0].dwEventState & NativeWinSCard.SCARD_STATE_PRESENT) != 0;
                                bool stillMute = (verify[0].dwEventState & NativeWinSCard.SCARD_STATE_MUTE) != 0;
                                if (stillPresent && stillMute)
                                {
                                    muteNotifiedMap[rName] = true;
                                    Emit(new Dictionary<string, object>
                                    {
                                        { "type", "card" },
                                        { "kind", "unsupported_card" },
                                        { "readerName", rName },
                                        { "cardType", "Unresponsive / Upside-Down Card" },
                                        { "errorMessage", "Card detected in " + rName + ", but the smart card chip cannot be read (mute). Flip or re-seat the CAC so the gold chip contacts face the reader pins, or scan the front PDF417 barcode." },
                                        { "receivedAt", DateTime.UtcNow.ToString("o") }
                                    });
                                }
                            }
                        }
                        else if (!rawPresent)
                        {
                            if (wasPresent || (muteNotifiedMap.ContainsKey(rName) && muteNotifiedMap[rName]))
                            {
                                presentMap[rName] = false;
                                muteNotifiedMap[rName] = false;
                                baselineThumbprints = SnapshotPersonalStoreThumbprints();
                            }
                        }
                    }
                }
            }
            finally
            {
                NativeWinSCard.SCardReleaseContext(ctx);
            }
        }
    }
}
'@

Add-Type -TypeDefinition $csharpCode -ReferencedAssemblies "System.Web.Extensions"
[JmasPcscNfc.Runner]::Run($Mode, $ReaderFilter) | Out-Null
