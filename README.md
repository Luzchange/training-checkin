# Check-in (JMAS)

> **Developed by Guru**  
> **Disclaimer:** This application does not record any data locally (runs in memory only by default unless you explicitly export a file or enable optional local session storage). Members must follow their local procedures before using this application.

A privacy-first, **Name-Only** attendance check-in application (Windows Full Installer `.exe`, Portable `.exe`, Android `.apk`, and Web) supporting **Phone-to-`.exe` wireless CAC scanning via QR** (pair your Android `.apk` or iPhone/Android browser over Wi-Fi or Mobile Hotspot), **Universal Windows Smart Card & NFC Readers** (`winscard.dll` contact + contactless), **back-camera ID scanning** (DoD CAC front PDF417, Uniformed Services `IDUS`, & Driver's License / State ID AAMVA PDF417), **USB/Bluetooth 2D HID barcode scanners**, **Office Google Drive / Google Sheets / Excel (`.xls`) & CSV export**, and manual entry fallback.

## 📱➡️💻 Use Your Phone to Scan CACs Directly into Check-in `.exe`

1. Launch **`Check-in`** on your Windows laptop or desktop and open the **`Phone → .exe`** scanner tab.
2. Connect your phone and Windows PC to the same Wi-Fi network — or turn on **Mobile Hotspot** on either your phone or Windows laptop for **100% offline field pairing** (zero internet required).
3. Scan the **216×216 QR Code** displayed in the Windows `.exe` with your **iPhone/Android Camera app** (or inside the **Check-in Android `.apk`**) to load the IP address and 6-digit PIN automatically.
4. Scan the **front 2D PDF417 barcode** on any CAC with your phone's autofocus rear camera. The phone extracts **ONLY the cardholder's Name (`LAST, FIRST M`)** locally, discards all ID numbers on the phone, and beams **Name Only** straight into your `.exe` attendance roster!

## ⬇️ Windows Installer & Portable `.exe` Downloads

Download the latest prebuilt Windows packages directly from **[GitHub Releases](https://github.com/Luzchange/training-checkin/releases/latest)**:
- **[`Check-in-Setup.exe`](https://github.com/Luzchange/training-checkin/releases/latest/download/Check-in-Setup.exe)** — Full Windows Setup Wizard installer (creates **Desktop & Start Menu shortcuts**, registers in **Windows Installed Apps** with uninstaller, supports **Windows Taskbar Jump Lists**, **System Tray**, persistent window position, and per-user install without requiring admin rights).
- **[`Check-in-Portable.exe`](https://github.com/Luzchange/training-checkin/releases/latest/download/Check-in-Portable.exe)** — Single-file portable Windows executable (zero install required, with built-in one-click **Create Desktop & Start Menu Shortcuts** inside *Windows App & Shortcuts*).
- **[`Check-in-win-x64-unpacked.zip`](https://github.com/Luzchange/training-checkin/releases/latest/download/Check-in-win-x64-unpacked.zip)** — Fast-launch unpacked folder containing `Check-in.exe`.

> **Tip:** To connect an existing local Windows scanner `.exe`, drop it into a `scanner/` folder next to `Check-in-Portable.exe` (auto-detected) or click **Browse** under **External Windows Scanner (.exe) Bridge**.

### Building the Windows Installer & Portable `.exe` from Source

```bash
npm install
npm run build:win
```

Outputs `release/Check-in-Setup.exe` (full Windows NSIS installer), `release/Check-in-Portable.exe` (single-file portable app), and `release/win-unpacked/Check-in.exe`.

---

## ⚠️ Important Compliance & Organizational Notice

> **"Use only where authorized by your organization. This tool records attendance; it does NOT authenticate a CAC or verify identity."**

* **Not DoD Approved:** This software has not been certified, endorsed, or approved by the Department of Defense (DoD), Defense Manpower Data Center (DMDC), or any federal agency.
* **Not an Authentication System:** Scanning a card's front barcode extracts plain visual text layout data for roster logging only. It does not perform public key infrastructure (PKI) cryptographic handshakes or smart-card chip verification.
* **Hosting Metadata Caveat:** Commercial or public static hosting providers (such as GitHub Pages or Vercel) process ordinary web request metadata (e.g., client IP addresses, User-Agent strings, access timestamps) in web server access logs when delivering the static HTML/JS bundle. However, attendance records, names, camera frames, and barcode payloads are processed strictly client-side on your device and are never sent to any hosting provider or external server.

---

## 🛡️ Essential Privacy & Security Boundaries

### Exact Privacy Copy
> *“Camera images and attendance records are processed locally by this app. Exporting or sharing a file sends information outside the app through the destination you choose.”*

### Boundaries Enforced:
1. **Device-Only Processing:** Zero backend, zero cloud database, zero telemetry, zero analytics, zero external CDNs or web fonts.
2. **Never Stored:**
   * Card photographs or camera frames (held transiently in memory only while decoding a frame).
   * Raw barcode payload strings (parsed immediately in memory into approved fields and discarded).
   * Full card identifiers, Social Security Numbers (SSN), DoD ID / EDIPI numbers, birth dates, or card serial numbers.
3. **Strict Name-Only CAC Retention:**
   * CAC & ID scans extract **ONLY** the Cardholder Display Name (e.g., `DOE, JOHN A`), discarding Branch, Rank, EDIPI / DoD ID, SSN, DOB, and Card Serial immediately in memory.
   * Attendee records contain only: Application-generated Record ID (UUID v4), Display Name, Check-in Timestamp (ISO 8601 with timezone), Entry Method (`scan` or `manual`), and Session ID.
4. **Memory-First Default:**
   * Attendance records default to in-memory state. Closing or reloading the browser page clears session data unless the organizer explicitly chooses *"Save this session on this device"*.
   * If local persistence is enabled, browser `localStorage` is used with a configurable automatic retention expiration (12h, 24h, 72h, or 7 days) and is purged automatically on startup.
5. **Spreadsheet Formula Injection Defense:**
   * CSV export neutralizes formula injection by sanitizing all fields starting with `=`, `+`, `-`, `@`, or control tabs/newlines (prepending single quotes `'`).
   * Filenames are generated with session date and session ID only, never containing attendee names or sensitive personal details.
6. **Strict Content Security Policy (CSP):**
   * Configured in `index.html` preventing outbound network calls (`connect-src 'self'`).

---

## 🔍 Barcode Symbology & Parser Specifications

### Supported ID Barcodes & Back-Camera Scanning
* **DoD CAC Front Barcode (Supported):** A stacked 2D **PDF417** barcode containing structured alphanumeric text.
  * **Supported Format:** DoD ID Barcode Specification (Version 1 & Version N layout, 88 to 89 characters), verified against *DoD ID Bar Code SDK Formats v7.5.0*.
  * **Retained Fields:** Cardholder Name (First Name chars 15–34, Last Name chars 35–60, Middle Initial char 88 if Version N) and optional Branch of Service.
  * **Discarded Fields:** PDI (chars 1–6), PDT (char 7), EDIPI / DoD ID (chars 8–14), Date of Birth, Expiration, and Card Serial.
* **Driver's License / State ID Back Barcode (Supported):** Standard **AAMVA CDS (v1–v10) PDF417** 2D barcode on the back of US/Canadian State IDs and Driver's Licenses.
  * **Retained Fields:** Cardholder Family Name (`DCS`/`DAB`), First/Given Name (`DAC`/`DCT`/`DAA`), and Middle Initial (`DAD`).
  * **Discarded Fields:** License/ID Number (`DAQ`), Date of Birth (`DBB`), Street Address (`DAG`), and all other PII fields.
* **Back Camera Auto-Lock & Multi-Pass Decode:** Automatically targets the rear/back camera on Windows tablets/laptops and mobile devices at Full HD (`1920x1080`), filters out Windows Hello IR sensors, provides an explicit camera dropdown, continuous autofocus, hardware zoom slider, and a **Snap ID** high-contrast still-frame decoder.
* **Universal Windows Smart Card / NFC (PC/SC):** Uses native Windows `winscard.dll` to detect USB and built-in smart card & contactless NFC readers, read PIN-free NIST SP 800-73 PIV/CAC certificates (`5FC101`/`5FC105`) and NFC Forum Type 4 NDEF text badges, and immediately discard numeric EDIPI identifiers before crossing IPC.
* **Back Barcode (Not Supported for Names):** The linear 1D **Code 39** barcode on the back of the card typically encodes only an EDIPI/personnel number and does not contain the cardholder's name. Operators are instructed to scan the front barcode.
* **Uncertainty & Fallback:** Variations in newer CAC formats, NextGen cards, or damaged barcodes fail safely with a notification: *"Barcode format not recognized as a verified front CAC barcode. Please use manual entry."* Guessed parsing is never passed off as verified.

---

## 🚀 Getting Started

### Prerequisites
- Node.js (v18.x or later)
- npm or pnpm

### Local Installation & Setup

```bash
# Clone the repository and enter the directory
cd training-checkin

# Install dependencies (ZXing, React, Lucide icons, Vitest)
npm install

# Start local development server
npm run dev
```

Visit `http://localhost:5173` in your browser.

### Running Automated Tests

```bash
# Run Vitest test suite
npm test
```

Tests cover:
- Synthetic 88/89-character CAC front barcode parsing
- Unsupported format rejection and oversized payload safety rejection
- PII non-retention and raw payload discarding
- CSV formula injection protection (`=`, `+`, `-`, `@`) and RFC 4180 escaping
- Memory-only defaults, persistence opt-in, retention expiration purge, and data deletion
- UI components (duplicate warning, manual fallback, search filter, edit/delete)

### Production Build

```bash
npm run build
```

The compiled static assets are generated in `dist/`.

---

## 📱 Native Android APK Build

The application is bundled into a native Android APK using Capacitor and Gradle.

### Built APK Location:
- [`training-checkin.apk`](file:///C:/Users/mgaku/Documents/antigravity/training-checkin/training-checkin.apk) (Root directory, ~5.0 MB)
- Original build output: `android/app/build/outputs/apk/debug/app-debug.apk`

### Native Android Permissions (`AndroidManifest.xml`):
- `android.permission.CAMERA`: Hardware camera capture for front barcode scanning
- `android.permission.VIBRATE`: Haptic confirmation on successful scan
- `android.hardware.camera.flash`: Torch toggle support in low-light environments

### How to Rebuild the APK:
```bash
# In the training-checkin directory:
npm run build:apk
```

Or step-by-step:
```bash
npm run build
npx cap sync android
cd android
.\gradlew.bat assembleDebug
```

### Installing on Device:
```bash
# Connect Android phone via USB with USB Debugging enabled:
adb install -r training-checkin.apk
```
Or transfer `training-checkin.apk` directly to your phone via USB/drive and tap to install (enable "Install unknown apps" in Android settings if prompted).

---

## 🌐 Deployment Instructions

### GitHub Pages
1. In `vite.config.ts`, `base: './'` is configured to ensure relative asset paths.
2. Push your repository to GitHub.
3. In GitHub repository settings: **Settings** > **Pages** > **Build and deployment**.
4. Choose **GitHub Actions** and use the standard static Vite deployment workflow, or deploy the `dist/` directory directly to the `gh-pages` branch.

### Vercel
1. Install the Vercel CLI (`npm i -g vercel`) or link via the Vercel Web Dashboard.
2. Build command: `npm run build`
3. Output directory: `dist`
4. The application is completely static and client-side.

---

## 📱 Device Testing Checklist

| Test Item | iPhone (Safari iOS 16+) | Android (Chrome 115+) | Desktop (Chrome/Firefox/Safari) |
| :--- | :---: | :---: | :---: |
| **Camera Permission Prompt** | Verified intentional prompt | Verified intentional prompt | Verified intentional prompt |
| **Rear Camera Preference** | Selects back camera | Selects environment lens | Defaults to webcam |
| **Camera Flip / Switching** | Multi-lens toggle | Multi-lens toggle | Switch devices if >1 |
| **Torch / Flashlight** | Supported on back track | Supported on back track | Disabled when unsupported |
| **Screen Backgrounding** | Camera track stops cleanly | Camera track stops cleanly | Tab switch stops tracks |
| **Scan Debouncing** | 3s hold debounce | 3s hold debounce | 3s hold debounce |
| **Duplicate Warning** | Banner + Keep/Add choice | Banner + Keep/Add choice | Banner + Keep/Add choice |
| **Manual Entry Fallback** | Instant touch form | Instant touch form | Full keyboard support |
| **Web Share API (CSV)** | Native iOS Share Sheet | Android Intent Picker | Fallback to direct download |
| **Print / PDF View** | Clean black & white print | Clean black & white print | Clean print view with sig lines |
| **High-Contrast Dark Mode**| Auto & manual toggle | Auto & manual toggle | Auto & manual toggle |
| **Screen Readers** | VoiceOver ARIA labels | TalkBack ARIA labels | NVDA / VoiceOver tested |

---

## 📄 License
MIT License. Provided for local attendance tracking workflows. Always follow local security and information protection guidelines.

