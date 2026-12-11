// 34 realistic queries (24 KO / 10 EN) with relevance predicates.
//
// RECONSTRUCTED set: the original 34-query probe from job #1352 (/tmp/omk-probe)
// was not reachable from this job's sandbox, so these are re-written to the same
// shape (natural requests, Korean with particles/endings, a few English). Numbers
// are therefore NOT directly comparable with the 53% / 74% of the earlier report.
//
// A catalog entry is "relevant" when ALL facet regexes match its
// `id + name + description` (NOT search_terms: those are the signal the
// retrievers index, matching on them would be circular) and `not` does not.
const P = (lang, q, facets, not = null) => ({ lang, q, facets, not });
const I = (s) => new RegExp(s, "i");

// facets prefixed with N() match only id+name; others match id+name+description
const N = (s) => ({ re: new RegExp(s, "i"), name: true });
const PDF_XLS = [N("pdf"), I("table|extract|convert|excel|xlsx|spreadsheet|csv")];
const REVIEW = [I("code[- ]review|review(s|ing)? (a |an |the |existing )?(github )?(pull request|pr\\b|diff|code)|(pull request|\\bpr\\b|diff)s? review")];
const COMMIT = [I("commit"), I("message|conventional|generat|writ")];
const FIG = [I("scientific|academic|paper|publication|manuscript|journal|nature"), I("figure|plot|chart|diagram|illustration|visuali")];
const LATEX = [I("latex"), I("paper|manuscript|article|writ|thesis|academic|document")];
const PPT = [I("pptx|powerpoint|slide|presentation|deck"), I("creat|generat|build|make|design|produce|writ")];
const SCRAPE = [I("scrap|crawl|firecrawl"), I("web|site|page|url|html|browser")];
const MEETING = [I("meeting"), I("notes|minutes|summar|action item|transcript")];
const SCRNA = [I("single[- ]cell|scrna|scanpy|seurat|rna-seq|bioinformatic")];
const SQLOPT = [I("sql|postgres|mysql|database"), I("optimi[sz]|slow quer|query performance|tuning|explain analyze")];
const DOCKER = [I("docker"), I("audit|review|lint|best practice|optimi[sz]|harden|validat|troubleshoot")];
const XLSF = [I("excel|xlsx|spreadsheet"), I("formula|function|vlookup|pivot")];
const WORD = [N("docx|word"), I("edit|creat|modif|track|read|generat|format")];
const TRANSL = [I("translat"), I("paper|academic|document|korean|english|text")];
const SEC = [I("vulnerab|security audit|security review|pentest|owasp|sast|security scan"), I("scan|audit|assess|detect")];
const TESTGEN = [I("(generat|writ|creat|scaffold)\\w* (\\w+ )?(unit |integration )?(tests?|test cases?)\\b|test generation|test[- ]writ")];
const APIDOC = [I("api"), I("doc|openapi|swagger"), I("generat|creat|writ|auto")];
const SLACK = [I("slack"), I("send|message|notif|post|webhook|alert")];
const GCAL = [I("calendar"), I("google|gcal|gws|event|schedul|meeting")];
const IMG = [I("image|photo|png|jpg|jpeg"), I("compress|resiz|optimi|thumbnail|scal|convert")];
const README = [I("readme"), I("writ|creat|generat|improv|craft|template|update")];
const VIZ = [I("data visuali[sz]|chart|plot|matplotlib|plotly"), I("creat|generat|make|build|draw")];
const EMAIL = [I("e-?mail|\\bmail\\b|gmail"), I("draft|writ|compos|repl|respond|send")];
const NOTION = [I("notion"), I("page|writ|creat|add|organi|updat|content|database")];
const CHANGELOG = [I("changelog|release notes"), I("git|commit|generat|writ|histor|release")];
const GHA = [I("github actions"), I("ci\\b|pipeline|workflow|build|test|deploy")];
const K8S = [I("kubernetes|k8s|helm"), I("deploy|helm|chart|manifest|cluster")];
const OCR = [I("ocr"), I("table|scan|document|pdf|image|text")];

const byQuery = {
  "PDF를 엑셀로 변환해줘": PDF_XLS,
  "PR 코드 리뷰 좀 해줘": REVIEW,
  "커밋 메시지를 자동으로 써주는 걸 만들고 싶어": COMMIT,
  "논문에 들어갈 그림을 깔끔하게 만들어줘": FIG,
  "논문을 LaTeX로 작성하고 싶어": LATEX,
  "파워포인트 발표자료를 만들어줘": PPT,
  "웹사이트에서 데이터를 크롤링해서 가져오고 싶어": SCRAPE,
  "회의록을 정리해서 액션 아이템을 뽑아줘": MEETING,
  "단일세포 RNA-seq 데이터를 분석해줘": SCRNA,
  "SQL 쿼리가 너무 느린데 최적화해줘": SQLOPT,
  "도커 컨테이너 설정을 점검해줘": DOCKER,
  "엑셀 수식을 대신 짜줘": XLSF,
  "워드 문서를 편집하고 싶어": WORD,
  "영어 논문을 한국어로 번역해줘": TRANSL,
  "보안 취약점을 점검해주는 스킬이 필요해": SEC,
  "테스트 코드를 자동으로 생성해줘": TESTGEN,
  "API 문서를 자동으로 만들어줘": APIDOC,
  "슬랙으로 알림을 보내고 싶어": SLACK,
  "구글 캘린더 일정을 관리해줘": GCAL,
  "이미지를 압축하고 크기를 바꿔줘": IMG,
  "프로젝트 README를 보기 좋게 써줘": README,
  "데이터를 시각화하는 차트를 그려줘": VIZ,
  "이메일 초안을 대신 써줘": EMAIL,
  "노션 페이지에 내용을 정리해서 넣어줘": NOTION,
  "convert a PDF into an Excel spreadsheet": PDF_XLS,
  "review my pull request for bugs": REVIEW,
  "generate unit tests for this module": TESTGEN,
  "scrape product prices from a website": SCRAPE,
  "help me write a changelog from git history": CHANGELOG,
  "create a slide deck from my notes": PPT,
  "analyze single-cell RNA-seq data": SCRNA,
  "set up a CI pipeline with GitHub Actions": GHA,
  "build a Kubernetes deployment with Helm": K8S,
  "extract tables from a scanned document with OCR": OCR,
};

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
export const CASES = readFileSync(join(here, "queries.txt"), "utf8")
  .trim()
  .split("\n")
  .map((l) => {
    const [lang, q] = l.split("|");
    if (!byQuery[q]) throw new Error("no predicate for " + q);
    return P(lang, q, byQuery[q]);
  });

export function isRelevant(c, e) {
  const t = `${e.id} ${e.name} ${e.description ?? ""}`;
  const n = `${e.id} ${e.name}`;
  return c.facets.every((f) => (f.name ? f.re.test(n) : f.test(t))) && !(c.not && c.not.test(t));
}
