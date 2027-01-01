# Changelog

All notable changes to Specter AI are documented in this file.

## [1.6.0] - 2027-01-02

### Added
- Sign in with a subscription instead of an API key: ChatGPT, Antigravity (Google AI plan), and Cursor / Grok Build. Choose from the models of that plan, and send screenshots to them. Specter runs each company's own program, which has to be installed and keeps the sign-in; Specter never sees a password or token
- "Questions to ask" and "Recap" buttons while recording
- "Your Instructions" on the Interview page: tone, length, and focus rules that are followed in every interview answer
- Smart routing (Models page, off by default): a fast model answers normal questions and hands hard ones to the active model before anything is shown. Each answer shows which model wrote it
- GPT-6.2 Sol in the OpenAI model list
- Listens to the computer's own sound on Windows, so the other side of a call is heard through headphones. Choose Computer sound, Microphone, or Both in Settings. Both labels who said what, so follow-up questions can refer to your own answers, and only the other side triggers an answer
- Auto-answer can respond after every pause instead of only to questions (Interview page)
- One-click import of a playbook as your CV, job description, or instructions
- Pressing Send or the Ask hotkey with nothing typed while recording answers what was just said, including speech from the last few seconds
- Interview page warns when Interview Mode is off or the profile has unsaved changes; uploading a CV turns Interview Mode on

### Security
- Updated Electron from 34 to 45 and the other packages the app ships with, which clears all known vulnerabilities reported for them. macOS 13 or later is now required; building from source needs Node.js 22.12 or later

### Changed
- The former "Codex plan" option is now the ChatGPT subscription. Sign in once inside Specter; the sign-in of the Codex CLI is no longer used
- The whole CV (up to 40,000 characters) and job description are sent with each question instead of keyword excerpts
- Up to 40 earlier messages and the last screenshot are sent with each question, so follow-ups are understood
- Rules, CV, job description and earlier messages are marked for prompt caching on OpenAI and Claude models, so repeated text is billed at the lower cached price
- Screenshots are answered sooner: models that see images no longer wait for text recognition
- Interview answers must open with a direct answer and cite specific CV facts. The generic default prompt no longer applies in Interview Mode; a custom one still does
- Speech is transcribed about 0.7 seconds after the speaker pauses instead of every 10 seconds, and silence is no longer sent for transcription
- Voice auto-answer sends the screen only when the Screen toggle is on

### Fixed
- PDF upload for CVs and playbooks failed because pdf.js had no worker, and extracted text lost its line breaks
- Questions split across two audio chunks were answered from the first half only
- Questions heard while another answer was streaming were dropped
- Speech was silently dropped when the transcription service refused a request as too many; it is now retried, and a message is shown if that fails
- Every request failed once a conversation passed 50 messages
- The token count and cost line under each answer never appeared; the cost now includes cached prices

## [1.5.0] - 2026-09-22

### Added
- Interview Profile (Dashboard > Interview): company + role, job description paste (20k chars), CV/resume paste or PDF/TXT upload, Interview Mode toggle, voice auto-answer toggle. Includes JD↔CV keyword match preview so you can see grounding coverage before the call
- Voice auto-answer: while the overlay mic is recording, each transcribed chunk is checked for interview questions and answered automatically in first person from your CV, mirroring JD language. 8s cooldown + duplicate detection, garbled audio returns "No question detected." Overlay status bar shows interview target, listening state, and last heard question
- JD/CV-grounded prompts: job description + resume are injected ahead of screen/transcript context (system prompt + user message) whenever Interview Mode is on; answers never invent jobs, dates, or skills not on the resume
- Regression tests for question detection, last-question extraction, and JD/CV grounding order

## [1.4.0] - 2026-08-27

### Added
- First-run setup wizard: provider selection (OpenRouter / OpenAI / Codex plan), API key validation with auto-detection (sk-or-/sk-proj-/legacy sk-), model picker with curated choices per provider, live end-to-end test query, hotkey walkthrough. Skippable via "Skip" — re-runnable from the tray menu ("Run Setup Wizard")
- Auto-update: silent background checks against GitHub Releases every 6 hours, with an overlay restart toast (confirms before restarting during active recording)
- Download website (/site): OS auto-detecting download button (incl. Apple Silicon via User-Agent Client Hints), mobile routing, install walkthroughs, FAQ. Deploys via GitHub Actions (site.yml) with Pages enablement
- Windows CI code-signing support via WINDOWS_CSC_LINK / WINDOWS_CSC_KEY_PASSWORD secrets (unsigned path unchanged when secrets absent)
- Stable, version-less release artifact names: specter-setup.exe, specter-portable.exe, specter-mac-{arch}.zip, specter-linux-{arch}.AppImage/.deb — permanent download links
- Codex CLI detection util and API-key provider detection util, unit tested
- Vitest test infrastructure; tests run in CI alongside typecheck

## [1.3.0] - 2026-08-23

### Added
- Send live screenshots to vision-capable OpenRouter models instead of relying only on OCR text
- Windows NSIS installer and portable `.exe` artifacts with distinct filenames
- Overlay error when screen capture fails, instead of silently sending empty context

### Changed
- Screen capture now uses Electron `desktopCapturer` first so packaged Windows builds work without external screenshot binaries
- OCR is best-effort: a Tesseract failure no longer drops the screenshot
- Native modules (`koffi`, `tesseract.js`, `screenshot-desktop`) are unpacked from the asar archive

### Fixed
- Packaged `.exe` builds failing to take screenshots
- Send doing nothing when a screenshot was attached with no typed question
- Active-window crop depending on the `sharp` devDependency, which is missing in production
