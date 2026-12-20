# S23 Ultra Cleanup + Termux Install Guide

Read-only paper mode only — never enter seed phrases or private keys into this app.

---

## Part 1: Tidy Up Your S23 Ultra First (Fix Lag & Slow X / Instagram Videos)

Do these quick safe steps **without deleting your personal data**:

1. **Check free storage (keep 15–20% free)**
   - Go to **Settings → Device care → Storage**.
   - Low free storage slows down UFS flash writes and makes X, Instagram, and Android stutter. Offload old large screen recordings/downloads if you're over ~85% full.
2. **Clear bloated app caches (stays logged in)**
   - Go to **Settings → Apps** and tap each app → **Storage → Clear cache** *(do NOT tap Clear data)*:
     - **X (Twitter)**
     - **Instagram**
     - **Chrome**
     - **YouTube / TikTok** (if installed)
3. **Turn off RAM Plus (common cause of S23 micro-stutter)**
   - Go to **Settings → Device care → Memory → RAM Plus**.
   - Turn **RAM Plus Off** (or set to minimum **2 GB**) and restart when prompted. The S23 Ultra's real RAM is faster than flash swap.
4. **Check why videos buffer slowly in X & Instagram**
   - Temporarily turn off any **VPN**, **ad blocker**, or custom **Private DNS** (*Settings → Connections → More connection settings → Private DNS*) and reload a video.
   - Toggle **Wi-Fi off** and test on **5G** (or vice versa) to rule out router/DNS throttling.
   - In **Instagram** → Settings → Data usage and media quality → make sure *Data Saver* is off.
   - In **X** → Settings → Accessibility, display, and languages → Data usage → ensure *Data saver* is off.
5. **Run Device Care optimize & update**
   - **Settings → Device care → Optimize now**.
   - Check **Settings → Security and privacy → Updates → Google Play system update** and **Settings → Software update**.
6. **Optional: Wipe System Cache Partition (safe, keeps all files)**
   - Power off the phone, plug it into a PC/USB-C charger (required on Samsung), hold **Volume Up + Power** until the Android Recovery screen appears.
   - Use volume keys to highlight **Wipe cache partition** → press Power → confirm **Yes** → select **Reboot system now**.
7. **After running Termux**, avoid keeping heavy background tabs/apps open, and run `termux-wake-unlock` whenever you're done so it doesn't drain battery.

---

## Part 2: Install & Run in Termux on Your S23 Ultra

> **Important:** Do **not** install Termux from the Google Play Store (that build is outdated). Install it from **F-Droid** or the official Termux GitHub releases page.

### Step 1: Set Termux battery permission
- **Settings → Apps → Termux → Battery → Unrestricted**.
- This prevents Android from killing the server mid-run.

### Step 2: Update Termux & install required tools
Open Termux and run:
```bash
pkg update && pkg upgrade -y
pkg install -y nodejs git unzip
node -v
```
Confirm `node -v` prints **v22.x** or newer (required for built-in `node:sqlite`).

### Step 3: Put the project folder inside Termux home
Use **one** of these methods:
- **From GitHub (recommended):** Export/sync this project from AI Studio to your GitHub repo, then in Termux run:
  ```bash
  git clone <YOUR_REPO_URL> solana-engine
  cd solana-engine
  ```
- **From a downloaded ZIP:** Run `termux-setup-storage` once, allow access, then copy and unzip into Termux's fast internal home folder (avoid running `npm install` directly inside `/sdcard/Download` because Android's shared storage breaks symlinks/permissions):
  ```bash
  termux-setup-storage
  cp ~/storage/downloads/<YOUR_ZIP_FILE>.zip ~/solana-engine.zip
  mkdir -p ~/solana-engine
  unzip ~/solana-engine.zip -d ~/solana-engine
  cd ~/solana-engine
  ```

### Step 4: Run the setup & low-memory production server
```bash
chmod +x termux_setup.sh
./termux_setup.sh
```
This script:
1. Checks Node 22+ and built-in `node:sqlite`.
2. Installs dependencies lightly (`npm install --no-audit --no-fund`).
3. Builds the static production UI (`npm run build`) so it uses far less RAM and battery than Vite dev mode.
4. Runs all 17 unit tests / 18 fixture checks across Phase 1, Phase 2, and Phase 3 gates.
5. Enables `termux-wake-lock` (if available) and starts the server at `http://localhost:3000`.

### Step 5: Open the dashboard on your S23 Ultra
- Open **Chrome** and visit **`http://localhost:3000`**.
- Tap Chrome menu `⋮` → **Add to Home screen** for an app-like icon.
- Go to **Live & Adapters** → tap **Fetch Live CPMM Signature** to test a live read-only `mainnet-beta` lookup.

### Starting & Stopping Later (Day-to-Day)
- **Start:**
  ```bash
  cd ~/solana-engine
  termux-wake-lock 2>/dev/null || true
  NODE_ENV=production npm start
  ```
- **Stop cleanly (frees CPU & battery immediately):**
  Press `Ctrl + C` in Termux, then run:
  ```bash
  termux-wake-unlock 2>/dev/null || true
  ```
- **Optional low-memory cleanup inside Termux** (if storage ever gets tight):
  ```bash
  npm cache clean --force
  pkg clean
  ```
- **Optional short launcher alias (`start-sol`):**
  ```bash
  echo "alias start-sol='cd ~/solana-engine-main && termux-wake-lock 2>/dev/null || true && NODE_ENV=production npm start'" >> ~/.bashrc && source ~/.bashrc
  ```
  Then simply type `start-sol` to launch the server anytime.

