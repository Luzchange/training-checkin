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
        public const uint SCARD_E_NO_READERS_AVAILABLE = 0x8010002E;
        public const uint SCARD_E_NO_SERVICE = 0x8010001D;
        public const uint SCARD_E_SERVICE_STOPPED = 0x8010001E;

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
                   l.Contains("panasonic") || l.Contains("fz-m1") || l.Contains("toughpad") ||
                   l.Contains("nxp") || l.Contains("pn54") || l.Contains("pn71") ||
                   (l.Contains("identiv") && (l.Contains("cl") || l.Contains("rf"))) ||
                   l.Contains("cl ") || l.EndsWith(" cl") || l.Contains("acr122");
        }

        private static bool IsPanasonicMatch(string name)
        {
            string l = (name ?? "").ToLowerInvariant();
            return l.Contains("panasonic") || l.Contains("fz-m1") || l.Contains("toughpad") ||
                   l.Contains("nxp") || l.Contains("pn54") || l.Contains("pn71") ||
                   l.Contains("nfc") || l.Contains("contactless") || l.Contains("picc");
        }

        private static Dictionary<string, object> BuildReaderInfo(string name, bool present)
        {
            return new Dictionary<string, object>
            {
                { "name", name },
                { "isContactless", IsContactlessName(name) },
                { "isPanasonicFzM1Match", IsPanasonicMatch(name) },
                { "cardPresent", present }
            };
        }

        private static byte[] TransmitWithChaining(IntPtr hCard, uint protocol, byte[] apdu, out byte sw1, out byte sw2)
        {
            sw1 = 0;
            sw2 = 0;
            var pio = new SCARD_IO_REQUEST
            {
                dwProtocol = protocol,
                cbPciLength = (uint)Marshal.SizeOf(typeof(SCARD_IO_REQUEST))
            };

            var output = new MemoryStream();
            byte[] cmd = apdu;
            int guard = 0;

            while (guard++ < 40)
            {
                byte[] recv = new byte[4096];
                uint recvLen = (uint)recv.Length;
                uint rc = NativeWinSCard.SCardTransmit(hCard, ref pio, cmd, (uint)cmd.Length, IntPtr.Zero, recv, ref recvLen);
                if (rc != NativeWinSCard.SCARD_S_SUCCESS || recvLen < 2)
                {
                    return null;
                }

                sw1 = recv[recvLen - 2];
                sw2 = recv[recvLen - 1];
                if (recvLen > 2)
                {
                    output.Write(recv, 0, (int)recvLen - 2);
                }

                if (sw1 == 0x61)
                {
                    // GET RESPONSE chaining for multi-frame X.509 certificates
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

        private static string TryReadPivCn(IntPtr hCard, uint protocol)
        {
            // Select NIST SP 800-73 PIV Application AID: A0 00 00 03 08 00 00 10 00
            byte[] selectPiv = new byte[] { 0x00, 0xA4, 0x04, 0x00, 0x09, 0xA0, 0x00, 0x00, 0x03, 0x08, 0x00, 0x00, 0x10, 0x00, 0x00 };
            byte sw1, sw2;
            TransmitWithChaining(hCard, protocol, selectPiv, out sw1, out sw2);
            if (sw1 != 0x90 || sw2 != 0x00) return null;

            // Try PIN-free Card Auth Cert (5FC101, contactless-accessible) then PIV Auth Cert (5FC105)
            byte[][] certGetDataApdus = new byte[][]
            {
                new byte[] { 0x00, 0xCB, 0x3F, 0xFF, 0x05, 0x5C, 0x03, 0x5F, 0xC1, 0x01, 0x00 },
                new byte[] { 0x00, 0xCB, 0x3F, 0xFF, 0x05, 0x5C, 0x03, 0x5F, 0xC1, 0x05, 0x00 }
            };

            foreach (var apdu in certGetDataApdus)
            {
                byte[] resp = TransmitWithChaining(hCard, protocol, apdu, out sw1, out sw2);
                if (sw1 == 0x90 && sw2 == 0x00 && resp != null && resp.Length > 10)
                {
                    byte[] der = ExtractPivCertificateDer(resp);
                    if (der != null && der.Length > 10)
                    {
                        try
                        {
                            using (var cert = new X509Certificate2(der))
                            {
                                string safeCn = StripEdipiFromCn(cert.Subject);
                                if (!string.IsNullOrWhiteSpace(safeCn))
                                {
                                    return safeCn;
                                }
                            }
                        }
                        catch
                        {
                            // Try next container
                        }
                    }
                }
            }

            return null;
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

        private static string TryReadNdefText(IntPtr hCard, uint protocol)
        {
            byte sw1, sw2;
            // Select NFC Forum Type 4 NDEF Application AID: D2 76 00 00 85 01 01
            byte[] selectNdefApp = new byte[] { 0x00, 0xA4, 0x04, 0x00, 0x07, 0xD2, 0x76, 0x00, 0x00, 0x85, 0x01, 0x01, 0x00 };
            TransmitWithChaining(hCard, protocol, selectNdefApp, out sw1, out sw2);
            if (sw1 != 0x90 || sw2 != 0x00) return null;

            // Default NDEF File ID E1 04
            byte[] selectNdefFile = new byte[] { 0x00, 0xA4, 0x00, 0x0C, 0x02, 0xE1, 0x04 };
            TransmitWithChaining(hCard, protocol, selectNdefFile, out sw1, out sw2);
            if (sw1 != 0x90 || sw2 != 0x00) return null;

            // Read 2-byte NLEN
            byte[] nlenResp = TransmitWithChaining(hCard, protocol, new byte[] { 0x00, 0xB0, 0x00, 0x00, 0x02 }, out sw1, out sw2);
            if (sw1 != 0x90 || sw2 != 0x00 || nlenResp == null || nlenResp.Length < 2) return null;

            int nlen = (nlenResp[0] << 8) | nlenResp[1];
            if (nlen <= 0 || nlen > 2048) return null;

            var ndefBuf = new MemoryStream();
            int offset = 2;
            int remaining = nlen;
            while (remaining > 0)
            {
                int chunk = Math.Min(remaining, 200);
                byte[] readApdu = new byte[] { 0x00, 0xB0, (byte)((offset >> 8) & 0xFF), (byte)(offset & 0xFF), (byte)chunk };
                byte[] part = TransmitWithChaining(hCard, protocol, readApdu, out sw1, out sw2);
                if (sw1 != 0x90 || sw2 != 0x00 || part == null || part.Length == 0) break;
                ndefBuf.Write(part, 0, part.Length);
                offset += part.Length;
                remaining -= part.Length;
            }

            return ParseNdefTextMessage(ndefBuf.ToArray());
        }

        private static void ReadTappedCard(IntPtr ctx, string readerName)
        {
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

            if (rc != NativeWinSCard.SCARD_S_SUCCESS || hCard == IntPtr.Zero)
            {
                return;
            }

            try
            {
                string pivCn = TryReadPivCn(hCard, protocol);
                if (!string.IsNullOrWhiteSpace(pivCn))
                {
                    Emit(new Dictionary<string, object>
                    {
                        { "type", "card" },
                        { "kind", "piv_cn" },
                        { "readerName", readerName },
                        { "subjectCn", pivCn },
                        { "cardType", IsContactlessName(readerName) ? "PIV / CAC (Contactless NFC)" : "PIV / CAC (Smart Card)" },
                        { "receivedAt", DateTime.UtcNow.ToString("o") }
                    });
                    return;
                }

                string ndefText = TryReadNdefText(hCard, protocol);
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
                    return;
                }

                Emit(new Dictionary<string, object>
                {
                    { "type", "card" },
                    { "kind", "unsupported_card" },
                    { "readerName", readerName },
                    { "cardType", "Contactless Card (No PIN-Free Name)" },
                    { "errorMessage", "Card tapped on " + readerName + ", but no PIN-free PIV/CAC certificate or NDEF name was exposed over NFC. Scan the front PDF417 barcode or use Manual Entry." },
                    { "receivedAt", DateTime.UtcNow.ToString("o") }
                });
            }
            finally
            {
                NativeWinSCard.SCardDisconnect(hCard, NativeWinSCard.SCARD_LEAVE_CARD);
            }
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
                    { "message", "Windows Smart Card service (SCardSvr) is not running or unavailable (0x" + rc.ToString("X8") + "). Ensure Smart Card service is enabled on your Panasonic FZ-M1." }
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
                            { "message", allReaders.Count > 0 ? "Listening on " + activeReaders.Count + " PC/SC NFC/Smart Card reader(s)." : "Waiting for Panasonic FZ-M1 NFC or USB PC/SC reader..." }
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
                        bool wasPresent = presentMap.ContainsKey(activeReaders[i]) && presentMap[activeReaders[i]];
                        states[i] = new SCARD_READERSTATE
                        {
                            szReader = activeReaders[i],
                            dwCurrentState = wasPresent ? NativeWinSCard.SCARD_STATE_PRESENT : NativeWinSCard.SCARD_STATE_EMPTY,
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
                        Thread.Sleep(1000);
                        continue;
                    }

                    for (int i = 0; i < states.Length; i++)
                    {
                        string rName = states[i].szReader;
                        bool nowPresent = (states[i].dwEventState & NativeWinSCard.SCARD_STATE_PRESENT) != 0 &&
                                          (states[i].dwEventState & NativeWinSCard.SCARD_STATE_MUTE) == 0;
                        bool wasPresent = presentMap.ContainsKey(rName) && presentMap[rName];

                        if (nowPresent && !wasPresent)
                        {
                            presentMap[rName] = true;
                            ReadTappedCard(ctx, rName);
                        }
                        else if (!nowPresent && wasPresent)
                        {
                            presentMap[rName] = false;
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
