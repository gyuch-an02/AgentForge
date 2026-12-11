// Purpose-line (`when`) rewrites used by compare-plans.mjs to test indexing variants without touching
// src/catalog/ngram.ts: the plan rewrites each entry's `when` text, then builds the normal index.
// The cutting rules are copied unchanged from commit 8b66b8c (kairos-job-1405, DESIGN §10):
// one particle OR one verb ending is cut from the end of each Korean word, and words that are glue on
// their own (or generic verbs once cut) are dropped. Rules, not a morphological analyser.
const KO_PARTICLES = [
  "으로부터", "에서부터", "에서의", "에서도", "으로도", "이라도", "까지", "부터", "에서", "으로", "에게", "한테",
  "처럼", "보다", "마다", "이나", "이랑", "과의", "와의", "로의", "에도", "대로",
  "을", "를", "은", "는", "이", "가", "의", "에", "로", "와", "과", "도", "만", "나", "랑",
];
// Verb endings are tried before particles ("설계하는" → 설계, not 설계하); bare 고/며 last.
const KO_ENDINGS = [
  "하고", "하거나", "하면서", "하며", "해서", "하는", "하기", "하게", "해야", "하려", "할", "한", "해",
  "되는", "되고", "되게", "된", "시키고", "시켜", "거나", "면서", "으며", "는지",
];
const KO_SUFFIXES = [...KO_ENDINGS, ...KO_PARTICLES, "고", "며"];
const KO_VERB_SUFFIXES = [...KO_ENDINGS, "고", "며"];
const KO_GLUE = new Set(
  (
    "때 싶을 싶은 싶어 같은 같이 할 한 하는 하고 있는 있고 있을 없는 없이 여러 전에 후에 새 새로 내 그 이 저 수 것 등 " +
    "필요할 필요한 가능한 맞는 맞게 맞춰 어떤 함께 실제 직접 다른 기존 모든 각 좀 더 잘 바로 쉽게 빠르게 " +
    "안전하게 제대로 따라 위해 통해 대해 관련 갖춘 쓸 쓰는 쓰고 써서 않고 않게 원할 할지 될 되는 " +
    "앱을 앱의 앱에 앱이 앱과 웹을 웹의 웹에 웹과 번에 읽고 보고 받고 찾고 넣고 알고 짜고 쓰고 들고 알아보 알아 알 만들 만들어 받 보 쓰 넣 찾 찾아 고르 다루 정하 있 없 하 되 주 가져오 꺼내 살펴보 살펴 파악"
  ).split(" ")
);
const EN_GLUE = new Set(
  "like using up through across including its them so out without when one s via such them their our who whose which".split(" ")
);

/** cut: "content" = particles and verb endings, "verbs" = verb endings only (particles kept). */
function koContent(word, cut) {
  if (KO_GLUE.has(word) || KO_SUFFIXES.includes(word)) return "";
  const list = cut === "verbs" ? KO_VERB_SUFFIXES : KO_SUFFIXES;
  // A one-letter suffix needs a stem of two letters or more (권한, 회의, 결과, 평가 stay whole).
  const x = list.find((x) => word.length >= x.length + (x.length === 1 ? 2 : 1) && word.endsWith(x));
  const w = x ? word.slice(0, -x.length) : word;
  return w.length >= 2 && !KO_GLUE.has(w) ? w : "";
}

/** Content words of a purpose line (en or ko), space-separated, for indexing only. */
export function whenKeywords(text, cut = "content") {
  const out = [];
  for (const m of String(text ?? "").toLowerCase().matchAll(/[a-z0-9]+|[가-힣]+/g)) {
    const t = m[0];
    if (t.charCodeAt(0) >= 0xac00) {
      const c = koContent(t, cut);
      if (c) out.push(c);
    } else if (!EN_GLUE.has(t)) out.push(t);
  }
  return out.join(" ");
}

/** Entries with `when` rewritten: "raw" (unchanged), "content", "verbs", or "none" (removed). */
export function withWhen(entries, mode) {
  if (mode === "raw") return entries;
  return entries.map((e) => {
    if (!e.when) return e;
    if (mode === "none") {
      const rest = { ...e };
      delete rest.when;
      return rest;
    }
    return { ...e, when: { en: whenKeywords(e.when.en, mode), ko: whenKeywords(e.when.ko, mode) } };
  });
}
