package mil.training.checkin;

import android.nfc.NdefMessage;
import android.nfc.NdefRecord;
import android.nfc.NfcAdapter;
import android.nfc.Tag;
import android.nfc.tech.IsoDep;
import android.nfc.tech.Ndef;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.GZIPInputStream;

/**
 * MainActivity with Native Android Hardware NFC Support (ISO 14443-4 PIV / DoD CAC & NDEF).
 *
 * PRIVACY GUARANTEE:
 * - Only PIN-free public X.509 Card Auth (5FC101) / PIV Auth (5FC105) Subject Common Name
 *   or NDEF text records are read locally in memory.
 * - Numeric EDIPI / DoD ID numbers are stripped in Java BEFORE crossing into the WebView.
 */
public class MainActivity extends BridgeActivity {
    private NfcAdapter nfcAdapter;
    private volatile boolean readerWanted = true;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        nfcAdapter = NfcAdapter.getDefaultAdapter(this);

        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView wv = getBridge().getWebView();
            wv.addJavascriptInterface(new AndroidNfcJsBridge(), "AndroidNfcBridge");
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        if (readerWanted) {
            enableNfcReader();
        }
    }

    @Override
    public void onPause() {
        disableNfcReader();
        super.onPause();
    }

    private void enableNfcReader() {
        if (nfcAdapter == null || !nfcAdapter.isEnabled()) return;
        try {
            Bundle opts = new Bundle();
            opts.putInt(NfcAdapter.EXTRA_READER_PRESENCE_CHECK_DELAY, 400);
            int flags = NfcAdapter.FLAG_READER_NFC_A
                    | NfcAdapter.FLAG_READER_NFC_B
                    | NfcAdapter.FLAG_READER_NFC_F
                    | NfcAdapter.FLAG_READER_NFC_V;
            nfcAdapter.enableReaderMode(this, this::onTagDiscovered, flags, opts);
        } catch (Exception ignored) {
        }
    }

    private void disableNfcReader() {
        if (nfcAdapter == null) return;
        try {
            nfcAdapter.disableReaderMode(this);
        } catch (Exception ignored) {
        }
    }

    public class AndroidNfcJsBridge {
        @JavascriptInterface
        public boolean isNfcSupported() {
            return nfcAdapter != null;
        }

        @JavascriptInterface
        public boolean isNfcEnabled() {
            return nfcAdapter != null && nfcAdapter.isEnabled();
        }

        @JavascriptInterface
        public void setReaderActive(boolean active) {
            readerWanted = active;
            runOnUiThread(() -> {
                if (active) enableNfcReader();
                else disableNfcReader();
            });
        }
    }

    private void emitNfcEventToWebView(JSONObject payload) {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        final String json = payload.toString();
        runOnUiThread(() -> {
            try {
                WebView wv = getBridge().getWebView();
                if (wv != null) {
                    String js = "window.dispatchEvent(new CustomEvent('androidNfcCard',{detail:" + json + "}));";
                    wv.evaluateJavascript(js, null);
                }
            } catch (Exception ignored) {
            }
        });
    }

    private void onTagDiscovered(Tag tag) {
        if (tag == null) return;

        // 1. Try ISO 14443-4 Smart Card (Dual-Interface DoD CAC / Federal PIV)
        IsoDep isoDep = IsoDep.get(tag);
        if (isoDep != null) {
            try {
                isoDep.connect();
                isoDep.setTimeout(3500);
                String safeCn = tryReadPivCardholderCn(isoDep);
                if (safeCn != null && !safeCn.isEmpty()) {
                    JSONObject ev = new JSONObject();
                    ev.put("kind", "piv_cn");
                    ev.put("readerName", "Android NFC");
                    ev.put("subjectCn", safeCn);
                    ev.put("cardType", "PIV / CAC (Contactless NFC)");
                    emitNfcEventToWebView(ev);
                    return;
                }
            } catch (Exception ignored) {
            } finally {
                try {
                    isoDep.close();
                } catch (Exception ignored) {
                }
            }
        }

        // 2. Try NFC Forum NDEF Text Badge
        Ndef ndef = Ndef.get(tag);
        if (ndef != null) {
            try {
                ndef.connect();
                NdefMessage msg = ndef.getNdefMessage();
                if (msg == null) msg = ndef.getCachedNdefMessage();
                String text = extractFirstNdefText(msg);
                if (text != null && !text.isEmpty()) {
                    JSONObject ev = new JSONObject();
                    ev.put("kind", "ndef_text");
                    ev.put("readerName", "Android NFC");
                    ev.put("ndefText", text);
                    ev.put("cardType", "NFC NDEF Badge");
                    emitNfcEventToWebView(ev);
                    return;
                }
            } catch (Exception ignored) {
            } finally {
                try {
                    ndef.close();
                } catch (Exception ignored) {
                }
            }
        }

        // 3. Card tapped, but no PIN-free contactless PIV cert or NDEF text exposed
        try {
            JSONObject ev = new JSONObject();
            ev.put("kind", "unsupported_card");
            ev.put("readerName", "Android NFC");
            ev.put("cardType", "Contactless Card");
            ev.put("errorMessage", "Card tapped via NFC, but it did not expose a PIN-free contactless CAC/PIV name. Scan the front 2D barcode with the Camera tab instead.");
            emitNfcEventToWebView(ev);
        } catch (Exception ignored) {
        }
    }

    private byte[] transceiveChained(IsoDep isoDep, byte[] apdu) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] cmd = apdu;
        int guard = 0;
        while (guard++ < 48) {
            byte[] resp = isoDep.transceive(cmd);
            if (resp == null || resp.length < 2) return null;
            int sw1 = resp[resp.length - 2] & 0xFF;
            int sw2 = resp[resp.length - 1] & 0xFF;
            if (resp.length > 2) {
                out.write(resp, 0, resp.length - 2);
            }
            if (sw1 == 0x61) {
                cmd = new byte[]{0x00, (byte) 0xC0, 0x00, 0x00, (byte) sw2};
                continue;
            }
            if (sw1 == 0x90 && sw2 == 0x00) {
                return out.toByteArray();
            }
            return null;
        }
        return null;
    }

    private String tryReadPivCardholderCn(IsoDep isoDep) throws Exception {
        byte[][] selectAids = new byte[][]{
                new byte[]{0x00, (byte) 0xA4, 0x04, 0x00, 0x09, (byte) 0xA0, 0x00, 0x00, 0x03, 0x08, 0x00, 0x00, 0x10, 0x00, 0x00},
                new byte[]{0x00, (byte) 0xA4, 0x04, 0x00, 0x0B, (byte) 0xA0, 0x00, 0x00, 0x03, 0x08, 0x00, 0x00, 0x10, 0x00, 0x01, 0x00, 0x00}
        };

        boolean selected = false;
        for (byte[] sel : selectAids) {
            if (transceiveChained(isoDep, sel) != null) {
                selected = true;
                break;
            }
        }
        if (!selected) return null;

        // 5FC101 = Card Auth Certificate (PIN-free over contactless NFC per NIST SP 800-73-4)
        // 5FC105 = PIV Auth Certificate
        byte[][] getDataCmds = new byte[][]{
                new byte[]{0x00, (byte) 0xCB, 0x3F, (byte) 0xFF, 0x05, 0x5C, 0x03, 0x5F, (byte) 0xC1, 0x01, 0x00},
                new byte[]{0x00, (byte) 0xCB, 0x3F, (byte) 0xFF, 0x05, 0x5C, 0x03, 0x5F, (byte) 0xC1, 0x05, 0x00}
        };

        for (byte[] cmd : getDataCmds) {
            byte[] tlv = transceiveChained(isoDep, cmd);
            if (tlv == null || tlv.length < 16) continue;
            byte[] der = extractCertDerFromBerTlv(tlv);
            if (der == null || der.length < 16) continue;
            try {
                CertificateFactory cf = CertificateFactory.getInstance("X.509");
                X509Certificate cert = (X509Certificate) cf.generateCertificate(new ByteArrayInputStream(der));
                String subject = cert.getSubjectX500Principal().getName();
                String safeCn = stripEdipiFromSubject(subject);
                if (safeCn != null && !safeCn.isEmpty()) {
                    return safeCn;
                }
            } catch (Exception ignored) {
            }
        }
        return null;
    }

    private byte[] extractCertDerFromBerTlv(byte[] data) {
        int pos = 0;
        int end = data.length;
        int[] outer = readTlvHeader(data, 0);
        if (outer != null && outer[0] == 0x53) {
            pos = outer[1];
            end = Math.min(data.length, outer[1] + outer[2]);
        }
        byte[] certBytes = null;
        boolean isGzip = false;
        while (pos < end) {
            int[] hdr = readTlvHeader(data, pos);
            if (hdr == null) break;
            int tag = hdr[0];
            int vOff = hdr[1];
            int vLen = hdr[2];
            if (vOff + vLen > data.length) break;
            if (tag == 0x70 && vLen > 0) {
                certBytes = Arrays.copyOfRange(data, vOff, vOff + vLen);
            } else if (tag == 0x71 && vLen >= 1 && (data[vOff] & 0x01) != 0) {
                isGzip = true;
            }
            pos = vOff + vLen;
        }
        if (certBytes == null) return null;
        if (isGzip || (certBytes.length >= 2 && (certBytes[0] & 0xFF) == 0x1F && (certBytes[1] & 0xFF) == 0x8B)) {
            try (GZIPInputStream gz = new GZIPInputStream(new ByteArrayInputStream(certBytes));
                 ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
                byte[] buf = new byte[1024];
                int n;
                while ((n = gz.read(buf)) > 0) bos.write(buf, 0, n);
                return bos.toByteArray();
            } catch (Exception e) {
                return null;
            }
        }
        return certBytes;
    }

    private int[] readTlvHeader(byte[] data, int offset) {
        if (data == null || offset >= data.length) return null;
        int i = offset;
        int tag = data[i++] & 0xFF;
        if ((tag & 0x1F) == 0x1F) {
            if (i >= data.length) return null;
            tag = (tag << 8) | (data[i++] & 0xFF);
        }
        if (i >= data.length) return null;
        int lenByte = data[i++] & 0xFF;
        int valLen;
        if ((lenByte & 0x80) == 0) {
            valLen = lenByte;
        } else {
            int count = lenByte & 0x7F;
            if (count == 0 || count > 4 || i + count > data.length) return null;
            valLen = 0;
            for (int k = 0; k < count; k++) {
                valLen = (valLen << 8) | (data[i++] & 0xFF);
            }
        }
        return new int[]{tag, i, valLen};
    }

    private String stripEdipiFromSubject(String subjectDn) {
        if (subjectDn == null || subjectDn.trim().isEmpty()) return null;
        Pattern p = Pattern.compile("(?:^|[,+]\\s*)CN\\s*=\\s*([^,+]+)", Pattern.CASE_INSENSITIVE);
        Matcher m = p.matcher(subjectDn);
        String cn = m.find() ? m.group(1).trim() : subjectDn.trim();
        if (cn.length() >= 2 && cn.startsWith("\"") && cn.endsWith("\"")) {
            cn = cn.substring(1, cn.length() - 1).trim();
        }
        if (cn.contains(".")) {
            String[] parts = cn.split("\\.");
            List<String> safe = new ArrayList<>();
            for (String seg : parts) {
                String t = seg.trim();
                if (!t.isEmpty() && !t.matches("^\\d+$")) {
                    safe.add(t);
                }
            }
            return String.join(".", safe);
        }
        return cn.replaceAll("\\b\\d{6,}\\b", "").trim();
    }

    private String extractFirstNdefText(NdefMessage msg) {
        if (msg == null || msg.getRecords() == null) return null;
        for (NdefRecord rec : msg.getRecords()) {
            if (rec.getTnf() == NdefRecord.TNF_WELL_KNOWN && Arrays.equals(rec.getType(), NdefRecord.RTD_TEXT)) {
                byte[] payload = rec.getPayload();
                if (payload == null || payload.length < 2) continue;
                int status = payload[0] & 0xFF;
                Charset enc = ((status & 0x80) != 0) ? StandardCharsets.UTF_16 : StandardCharsets.UTF_8;
                int langLen = status & 0x3F;
                if (1 + langLen < payload.length) {
                    return new String(payload, 1 + langLen, payload.length - 1 - langLen, enc).trim();
                }
            }
        }
        return null;
    }
}
