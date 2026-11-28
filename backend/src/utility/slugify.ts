// Unicode-aware slugs: keeps letters, combining marks and digits from any
// script, so Bangla names work ("ম্যাজিক মগ" → "ম্যাজিক-মগ") instead of
// collapsing to an empty slug like the old a-z0-9-only version did.
// Combining marks (\p{M}) must be kept: Bangla vowel signs and the hasanta
// (্) are marks, and dropping them would change the word.
const MAX_SLUG_LENGTH = 150; // slug columns are VARCHAR(191)

const slugify = (value: string) => {
    const slug = value
        // One canonical form, so the same visible text always gives the same slug.
        .normalize("NFC")
        .trim()
        .toLowerCase()
        // Zero-width joiners (used in some Bangla conjuncts) and other format
        // characters are invisible; drop them rather than turning them into "-".
        .replace(/\p{Cf}/gu, "")
        .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
        .replace(/^-+|-+$/g, "");

    // Cut on a code-point boundary and never leave a trailing dash.
    return Array.from(slug).slice(0, MAX_SLUG_LENGTH).join("").replace(/-+$/g, "");
};

export default slugify;
