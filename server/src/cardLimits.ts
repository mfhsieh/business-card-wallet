// Shared prose storage limits. These are deliberately generous:
// loading or deriving a card must not silently truncate ordinary
// notes/background/email text (2027-01-02 review). Client import
// and form derivation import the same values as the server schema.
export const NOTES_LIMIT = 20_000;
export const BACKGROUND_LIMIT = 50_000;
export const EMAIL_SUBJECT_LIMIT = 1_000;
export const EMAIL_BODY_LIMIT = 50_000;
