# Harmony

**Harmony** is a personal multi-cloud music streaming player and storage pooling console. It pools multiple **Google Drive** accounts and **MEGA.nz** accounts/folders into a unified music library with universal audio decoding, seamless audio streaming, and multi-device playback handoff.

---

## 🚀 Quick Setup & Options

### Option A: MEGA.nz (Zero-Backend / Instant Setup)
If you want to use Harmony immediately without Google Cloud Console or Supabase Edge Functions:
1. Open the **Harmony Console** (`/console` or click the hard drive icon in the header).
2. Click **Add MEGA.nz**.
3. Choose either:
   - **MEGA Account**: Enter your MEGA account email and password (20 GB – 50 GB free).
   - **Shared Folder Link**: Paste any public or shared folder link (e.g. `https://mega.nz/folder/...`).
4. Harmony connects directly using MEGA's browser API, decrypts metadata and audio client-side, and streams music instantly!

---

### Option B: Google Drive + Supabase (Full Cloud Sync)

If you are using Google Drive accounts and encountered **"Failed to send a request to the Edge Function"**, here is what that means and how to resolve it:

#### What causes "Failed to send a request to the Edge Function"?
The Google Drive OAuth token exchange and secure token refresh flow run inside Supabase Edge Functions (`drive-oauth` and `get-drive-token`) to prevent exposing your `GOOGLE_CLIENT_SECRET` in the browser or GitHub Secrets. If those functions haven't been deployed yet to your Supabase project, Supabase returns this error.

#### Step-by-Step Fix:
1. **Log in to Supabase CLI**:
   ```bash
   npx supabase login
   ```
2. **Link your Supabase Project**:
   ```bash
   npx supabase link --project-ref your-project-id
   ```
3. **Run the Database Migrations**:
   Go to your Supabase Dashboard -> **SQL Editor**, and run the SQL script found in `supabase/schema.sql`.
4. **Set Google Cloud Secrets in Supabase**:
   In the Supabase Dashboard -> **Settings -> Edge Functions -> Secrets** (or via CLI):
   ```bash
   npx supabase secrets set GOOGLE_CLIENT_ID="your-client-id.apps.googleusercontent.com"
   npx supabase secrets set GOOGLE_CLIENT_SECRET="your-google-client-secret"
   ```
5. **Deploy the Edge Functions**:
   ```bash
   npx supabase functions deploy drive-oauth --no-verify-jwt
   npx supabase functions deploy get-drive-token --no-verify-jwt
   ```
6. **Set up Google Cloud Console Redirect URI**:
   In Google Cloud Console -> **APIs & Services -> Credentials -> OAuth 2.0 Client IDs**:
   Add your authorized JavaScript origins and Redirect URI:
   - Development: `http://localhost:3000/`
   - Production (GitHub Pages): `https://<username>.github.io/<repo>/`

---

## 📦 GitHub Pages Deployment

Harmony includes an automated GitHub Actions workflow in `.github/workflows/deploy.yml`.

### Required GitHub Repository Secrets
Under your GitHub repository -> **Settings -> Secrets and variables -> Actions**, add:
- `VITE_SUPABASE_URL`: `https://your-project.supabase.co`
- `VITE_SUPABASE_ANON_KEY`: Your Supabase anon public key
- `VITE_GOOGLE_CLIENT_ID`: Your Google OAuth Client ID
- `VITE_ADMIN_UID`: (Optional) Your Supabase User UUID to restrict `/console` access to your account only.

*Note: Your `GOOGLE_CLIENT_SECRET` is never placed in GitHub Secrets. It stays securely in Supabase Edge Function secrets.*

---

## 🎵 Features
- **Storage Pooling**: Merge multiple 15GB Google Drive accounts and 20GB-50GB MEGA accounts into a single multi-hundred GB music library.
- **Auto-Overflow SD Card Upload**: Select a local SD card folder with subfolders (e.g. `ENGLISH`, `BANGLA`, `HINDI`); Harmony fills up each drive to its limit and automatically overflows to the next drive.
- **Universal Audio Engine**: Native `<audio>` streaming for MP3, FLAC, M4A, AAC, WAV, OGG, OPUS, with in-browser WebAssembly FFmpeg fallback for exotic formats (APE, DSF, WMA, AIFF).
- **Multi-Device Handoff**: See active devices and transfer playback smoothly between your desktop and mobile phone in real-time.
- **Progressive Web App (PWA)**: Installable on Android and iOS with offline browser caching.
