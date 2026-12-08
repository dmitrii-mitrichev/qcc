//! Finding entries by words, without a stemmer: BM25 over whole words, and for a
//! word that does not occur as written, its closest form by shared trigrams
//! (`тесты` finds `тест`, `worktrees` finds `worktree`). Hundreds of entries are
//! scored afresh on each query; nothing is indexed ahead.

use std::collections::{HashMap, HashSet};

use crate::model::Entry;

/// BM25's usual constants.
const K1: f64 = 1.2;
const B: f64 = 0.75;
/// How alike two words must be, by trigrams, to count as forms of one word.
const SAME_WORD: f64 = 0.5;
/// A word found only by its form counts for less than one found as written.
const FORM_WEIGHT: f64 = 0.7;

/// Lowercase words of letters and digits; `ё` is `е`, as Russian writers mix them.
pub fn words(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(|word| word.to_lowercase().replace('ё', "е"))
        .filter(|word| word.chars().count() > 1 || word.chars().all(|c| c.is_ascii_digit()))
        .collect()
}

/// The trigrams of a word with its ends marked, so short words have some too.
pub fn trigrams(word: &str) -> HashSet<[char; 3]> {
    let chars: Vec<char> = std::iter::once(' ').chain(word.chars()).chain([' ']).collect();
    chars.windows(3).map(|w| [w[0], w[1], w[2]]).collect()
}

/// The Dice coefficient of two sets of trigrams: 1 for the same, 0 for nothing shared.
fn dice(a: &HashSet<[char; 3]>, b: &HashSet<[char; 3]>) -> f64 {
    if a.is_empty() && b.is_empty() {
        return 1.0;
    }
    let shared = a.intersection(b).count();
    2.0 * shared as f64 / (a.len() + b.len()) as f64
}

/// How alike two texts are, from 0 to 1, by the trigrams of all their words: for
/// spotting an entry that says what another already says.
pub fn likeness(a: &str, b: &str) -> f64 {
    let grams = |text: &str| -> HashSet<[char; 3]> {
        words(text).iter().flat_map(|word| trigrams(word)).collect()
    };
    let (a, b) = (grams(a), grams(b));
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    dice(&a, &b)
}

/// The words of an entry, the title and tags counted twice: they say what it is about.
fn entry_words(entry: &Entry) -> Vec<String> {
    let mut all = words(&entry.title);
    all.extend(words(&entry.title));
    for tag in &entry.tags {
        all.extend(words(tag));
        all.extend(words(tag));
    }
    all.extend(words(&entry.body));
    all.extend(entry.why.iter().flat_map(|why| words(why)));
    all.extend(entry.refs.iter().flat_map(|reference| words(reference)));
    all
}

struct Doc<'a> {
    entry: &'a Entry,
    counts: HashMap<String, usize>,
    len: usize,
}

/// Score each entry for `query`, best first; entries that match none of its words
/// are left out.
pub fn rank<'a>(query: &str, entries: &[&'a Entry]) -> Vec<(&'a Entry, f64)> {
    let query: Vec<String> = {
        let mut seen = HashSet::new();
        words(query).into_iter().filter(|word| seen.insert(word.clone())).collect()
    };
    if query.is_empty() || entries.is_empty() {
        return Vec::new();
    }
    let docs: Vec<Doc> = entries
        .iter()
        .map(|entry| {
            let words = entry_words(entry);
            let mut counts = HashMap::new();
            for word in &words {
                *counts.entry(word.clone()).or_insert(0) += 1;
            }
            Doc { entry, counts, len: words.len() }
        })
        .collect();
    let n = docs.len() as f64;
    let average = docs.iter().map(|doc| doc.len).sum::<usize>() as f64 / n;
    let idf = |found_in: usize| ((n - found_in as f64 + 0.5) / (found_in as f64 + 0.5) + 1.0).ln();
    let bm25 = |count: usize, len: usize, idf: f64| {
        let count = count as f64;
        idf * count * (K1 + 1.0) / (count + K1 * (1.0 - B + B * len as f64 / average.max(1.0)))
    };

    let mut scores = vec![0.0; docs.len()];
    for word in &query {
        let grams = trigrams(word);
        // Per document: how often the word occurs, as written or as its closest form.
        let matches: Vec<Option<(usize, f64)>> = docs
            .iter()
            .map(|doc| {
                if let Some(&count) = doc.counts.get(word) {
                    return Some((count, 1.0));
                }
                let (form, likeness) = doc
                    .counts
                    .keys()
                    .map(|other| (other, dice(&grams, &trigrams(other))))
                    .max_by(|a, b| a.1.total_cmp(&b.1))?;
                (likeness >= SAME_WORD).then(|| (doc.counts[form], likeness * FORM_WEIGHT))
            })
            .collect();
        let idf = idf(matches.iter().flatten().count());
        for (index, found) in matches.into_iter().enumerate() {
            if let Some((count, weight)) = found {
                scores[index] += weight * bm25(count, docs[index].len, idf);
            }
        }
    }
    let mut ranked: Vec<(&Entry, f64)> = docs
        .iter()
        .zip(scores)
        .filter(|(_, score)| *score > 0.0)
        .map(|(doc, score)| (doc.entry, score))
        .collect();
    ranked.sort_by(|a, b| b.1.total_cmp(&a.1));
    ranked
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::tests_support::entry;

    #[test]
    fn words_are_lowercase_and_split_on_anything_else() {
        assert_eq!(words("Git-Worktree's ёлка, v2 a 7"), ["git", "worktree", "елка", "v2", "7"]);
    }

    #[test]
    fn a_form_of_a_word_finds_it() {
        let tests = entry("a", "Тест e2e идёт на провайдере echo");
        let gui = entry("b", "GUI проверяют на виртуальном дисплее");
        let entries = [&tests, &gui];
        let found = rank("тесты", &entries);
        assert_eq!(found.iter().map(|(e, _)| e.id.as_str()).collect::<Vec<_>>(), ["a"]);
        let found = rank("worktrees провайдер", &entries);
        assert_eq!(found[0].0.id, "a");
        assert!(rank("kubernetes", &entries).is_empty());
    }

    #[test]
    fn a_word_as_written_beats_its_form() {
        let exact = entry("a", "worktree layout");
        let form = entry("b", "worktrees everywhere");
        let other = entry("c", "nothing to see");
        let found = rank("worktree", &[&form, &exact, &other]);
        assert_eq!(found.iter().map(|(e, _)| e.id.as_str()).collect::<Vec<_>>(), ["a", "b"]);
    }

    #[test]
    fn rewordings_are_alike_and_other_things_are_not() {
        let a = "Never push without an explicit request";
        assert!(likeness(a, "never push without explicit requests") > 0.8);
        assert!(likeness(a, "Tests run on the echo provider") < 0.3);
        assert_eq!(likeness("", a), 0.0);
    }
}
