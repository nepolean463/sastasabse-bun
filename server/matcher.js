/**
 * Product name matcher — normalizes and matches product names across platforms.
 * Uses fuzzy string matching to identify the same product listed under different names.
 */

export function levenshtein(a, b) {
    const matrix = [];
    for (let i = 0; i <= b.length; i++) matrix[i] = [i];
    for (let j = 0; j <= a.length; j++) matrix[0][j] = j;

    for (let i = 1; i <= b.length; i++) {
        for (let j = 1; j <= a.length; j++) {
            if (b.charAt(i - 1) === a.charAt(j - 1)) {
                matrix[i][j] = matrix[i - 1][j - 1];
            } else {
                matrix[i][j] = Math.min(
                    matrix[i - 1][j - 1] + 1,
                    matrix[i][j - 1] + 1,
                    matrix[i - 1][j] + 1
                );
            }
        }
    }
    return matrix[b.length][a.length];
}

export function similarity(a, b) {
    const maxLen = Math.max(a.length, b.length);
    if (maxLen === 0) return 1;
    return 1 - levenshtein(a, b) / maxLen;
}

/**
 * Normalize a product name for comparison
 */
export function normalize(name) {
    return name
        .toLowerCase()
        .replace(/[^\w\s]/g, ' ')     // Remove special chars
        .replace(/\b(pack of|pack)\b/g, '')
        .replace(/\b(combo|offer|save|new|best)\b/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Extract quantity info from a product name or weight field
 */
export function extractQuantity(text) {
    if (!text) return null;
    const match = text.match(/(\d+\.?\d*)\s*(kg|g|gm|gram|ml|l|litre|liter|pc|pcs|pack|unit)/i);
    if (!match) return null;

    let value = parseFloat(match[1]);
    let unit = match[2].toLowerCase();

    // Normalize to base units
    if (unit === 'g' || unit === 'gm' || unit === 'gram') {
        value = value / 1000;
        unit = 'kg';
    } else if (unit === 'ml') {
        value = value / 1000;
        unit = 'l';
    } else if (unit === 'litre' || unit === 'liter') {
        unit = 'l';
    }

    return { value, unit };
}

/**
 * Calculate unit price (per kg or per L)
 */
export function calcUnitPrice(price, quantityText) {
    const qty = extractQuantity(quantityText);
    if (!qty || qty.value === 0) return null;
    return Math.round((price / qty.value) * 100) / 100;
}

/**
 * Find best match for a product in search results based on name + brand
 */
export function findBestMatch(searchTerm, brandPrefs, results) {
    if (!results || results.length === 0) return null;

    const normalizedSearch = normalize(searchTerm);
    const brands = (brandPrefs || '').split(',').map((b) => b.trim().toLowerCase()).filter(Boolean);

    let bestScore = -1;
    let bestMatch = null;

    for (const result of results) {
        const normalizedResult = normalize(result.product_name || '');

        // Base similarity score
        let score = similarity(normalizedSearch, normalizedResult) * 50;

        // Brand match bonus
        if (brands.length > 0) {
            const resultLower = (result.product_name || '').toLowerCase();
            const brandLower = (result.brand || '').toLowerCase();
            for (const brand of brands) {
                if (resultLower.includes(brand) || brandLower.includes(brand)) {
                    score += 30;
                    break;
                }
            }
        }

        // Keyword overlap bonus
        const searchWords = normalizedSearch.split(' ').filter((w) => w.length > 2);
        const resultWords = normalizedResult.split(' ');
        const overlap = searchWords.filter((w) => resultWords.some((rw) => rw.includes(w) || w.includes(rw)));
        score += (overlap.length / Math.max(searchWords.length, 1)) * 20;

        if (score > bestScore) {
            bestScore = score;
            bestMatch = { ...result, matchScore: Math.round(score) };
        }
    }

    return bestMatch;
}
