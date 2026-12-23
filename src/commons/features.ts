/**
 * What the app offers. Off, a feature has no way in and does no work in the
 * background, but its code, its data and its fields in the categories all stay,
 * so switching it back on is the edit below — plus the steps in `AGENTS.md`,
 * "Features switched off".
 *
 * A mutable object rather than constants, so a test can switch one on.
 */
export const FEATURES = {
  /**
   * The document vault: its pages, files on posts, and the mirror of her
   * general Drive folder. Not the Drive sign-in nor the daily backup
   * (`src/drive/backup.ts`), which never depend on it.
   */
  documents: false,
  /** Push reminders: "Créer une notification" and the Profil switch. */
  reminders: false,
};
