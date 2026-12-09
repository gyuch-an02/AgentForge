// Paired EN/KO query set (same intent in both languages) for measuring whether the
// bilingual "when" lines help. 55 intents x 2 languages. Relevance = all facet regexes
// match id+name+description (same rule as cases.mjs; search_terms and `when` are never
// used to judge, to avoid circularity). Written by hand for kairos-job-1376.
const I = (s) => new RegExp(s, "i");
const N = (s) => ({ re: new RegExp(s, "i"), name: true });
export const AB = [
  [[N("pdf"), I("table|extract|excel|xlsx|csv|spreadsheet")], "I need to pull the tables out of a PDF into a spreadsheet", "PDF 안에 있는 표를 뽑아서 스프레드시트로 옮기고 싶어요"],
  [[I("code[- ]review|review(s|ing)? (a |an |the )?(github )?(pull request|pr\\b|diff|code)")], "give my pull request a careful review before I merge it", "머지하기 전에 내 풀 리퀘스트를 꼼꼼히 검토해 줬으면 좋겠어"],
  [[I("commit"), I("message|conventional|generat|writ")], "write good commit messages for my staged changes", "스테이징한 변경 내용에 맞는 커밋 메시지를 써 주세요"],
  [[I("scientific|academic|paper|publication|manuscript|journal"), I("figure|plot|chart|diagram|visuali")], "make publication-quality figures for my research paper", "연구 논문에 넣을 출판 수준의 그림을 만들고 싶습니다"],
  [[I("latex"), I("paper|manuscript|article|thesis|document|writ")], "I want to write my thesis in LaTeX", "학위 논문을 LaTeX로 쓰려고 하는데 도와줄 도구가 있나요"],
  [[I("pptx|powerpoint|slide|presentation|deck")], "turn my notes into a slide deck for tomorrow's talk", "내일 발표에 쓸 슬라이드를 만들어 주세요"],
  [[I("scrap|crawl|firecrawl"), I("web|site|page|url|html|browser")], "scrape data from websites that load content dynamically", "동적으로 불러오는 웹사이트에서 데이터를 긁어오고 싶어요"],
  [[I("meeting"), I("notes|minutes|summar|action item|transcript")], "summarize a meeting recording and list the action items", "회의 녹취를 요약하고 해야 할 일을 정리해 줘"],
  [[I("single[- ]cell|scrna|scanpy|seurat|rna-seq|bioinformatic")], "analyze my single-cell sequencing data", "단일세포 시퀀싱 데이터를 분석하고 싶어"],
  [[I("sql|postgres|mysql|database"), I("optimi[sz]|slow quer|query performance|tuning|explain analyze")], "my database queries are slow and need tuning", "데이터베이스 쿼리가 느려서 튜닝해야 해요"],
  [[I("docker"), I("audit|review|lint|best practice|optimi[sz]|harden|validat|troubleshoot|compose|image")], "improve my Dockerfile and container setup", "Dockerfile과 컨테이너 설정을 개선하고 싶어요"],
  [[I("excel|xlsx|spreadsheet"), I("formula|function|vlookup|pivot")], "help me with complicated Excel formulas and pivot tables", "복잡한 엑셀 수식과 피벗 테이블을 도와줘"],
  [[N("docx|word"), I("edit|creat|modif|track|read|generat|format")], "create and edit Word documents with tracked changes", "변경 내용 추적이 되는 워드 문서를 만들고 고치고 싶어"],
  [[I("translat"), I("paper|academic|document|korean|english|text|locali")], "translate documents while keeping the formatting intact", "서식을 그대로 유지하면서 문서를 번역하고 싶어요"],
  [[I("vulnerab|security audit|security review|pentest|owasp|sast|security scan"), I("scan|audit|assess|detect|review")], "check my code for security vulnerabilities", "내 코드의 보안 취약점을 점검하고 싶어"],
  [[I("(generat|writ|creat|scaffold)\\w* (\\w+ )?(unit |integration )?(tests?|test cases?)\\b|test generation|test[- ]writ")], "write unit tests for code that has none", "테스트가 하나도 없는 코드에 단위 테스트를 만들어 줘"],
  [[I("api"), I("doc|openapi|swagger"), I("generat|creat|writ|auto")], "generate API documentation from my OpenAPI spec", "OpenAPI 명세로 API 문서를 만들어 주세요"],
  [[I("slack"), I("send|message|notif|post|webhook|alert")], "post notifications to a Slack channel", "슬랙 채널로 알림 메시지를 보내고 싶어"],
  [[I("calendar"), I("google|gcal|gws|event|schedul|meeting")], "manage my Google Calendar events and schedule meetings", "구글 캘린더 일정을 관리하고 회의를 잡고 싶어"],
  [[I("image|photo|png|jpg|jpeg"), I("compress|resiz|optimi|thumbnail|scal|convert")], "shrink and resize a batch of images", "이미지 여러 장의 용량을 줄이고 크기를 바꾸고 싶어요"],
  [[I("readme"), I("writ|creat|generat|improv|craft|template|update")], "write a clear README for my project", "내 프로젝트의 README를 깔끔하게 작성해 줘"],
  [[I("data visuali[sz]|chart|plot|matplotlib|plotly"), I("creat|generat|make|build|draw")], "draw charts to visualize my dataset", "데이터셋을 시각화하는 차트를 그리고 싶어"],
  [[I("e-?mail|\\bmail\\b|gmail"), I("draft|writ|compos|repl|respond|send")], "draft replies to my emails", "받은 이메일에 보낼 답장 초안을 써 줘"],
  [[I("notion"), I("page|writ|creat|add|organi|updat|content|database")], "organize my notes into Notion pages", "내 메모를 노션 페이지로 정리해서 넣고 싶어"],
  [[I("changelog|release notes"), I("git|commit|generat|writ|histor|release")], "generate release notes from the git history", "깃 기록으로 릴리스 노트를 만들어 줘"],
  [[I("github actions"), I("ci\\b|pipeline|workflow|build|test|deploy")], "set up a CI pipeline on GitHub Actions", "깃허브 액션으로 CI 파이프라인을 구성하고 싶어"],
  [[I("kubernetes|k8s|helm"), I("deploy|helm|chart|manifest|cluster")], "deploy my app to a Kubernetes cluster", "내 앱을 쿠버네티스 클러스터에 배포하고 싶어요"],
  [[I("ocr"), I("table|scan|document|pdf|image|text")], "read text out of scanned documents", "스캔한 문서에서 글자를 읽어내고 싶어"],
  [[I("terraform|infrastructure as code|pulumi|cloudformation")], "manage my cloud infrastructure as code", "클라우드 인프라를 코드로 관리하고 싶어요"],
  [[I("react|frontend|front-end|ui\\b"), I("design|component|build|creat|polish|style")], "design a polished frontend interface", "완성도 높은 프론트엔드 화면을 디자인하고 싶어"],
  [[I("refactor"), I("code|python|clean|legacy|typescript|java")], "refactor messy legacy code safely", "지저분한 기존 코드를 안전하게 리팩터링하고 싶어"],
  [[I("debug"), I("bug|error|fail|crash|issue|root cause")], "track down the root cause of a stubborn bug", "끈질긴 버그의 근본 원인을 찾아야 해요"],
  [[I("git"), I("branch|worktree|merge|rebase|conflict")], "resolve git merge conflicts and manage branches", "깃 머지 충돌을 해결하고 브랜치를 관리하고 싶어"],
  [[I("migration"), I("database|sql|schema|postgres|prisma|alembic")], "migrate my database schema without downtime", "서비스를 멈추지 않고 데이터베이스 스키마를 바꾸고 싶어요"],
  [[I("\\bseo\\b|search engine optim")], "improve my website's SEO ranking", "내 웹사이트의 검색 엔진 최적화를 하고 싶어"],
  [[I("accessib|a11y|wcag")], "audit my site for accessibility problems", "내 사이트의 접근성 문제를 점검하고 싶어요"],
  [[I("video"), I("creat|edit|render|generat|make|produc")], "make an edited video programmatically", "코드로 영상을 만들고 편집하고 싶어"],
  [[I("prompt"), I("engineer|optimi|improv|writ|craft|design")], "improve and optimize my prompts for an LLM", "LLM에 넣는 프롬프트를 다듬고 개선하고 싶어요"],
  [[I("mcp"), I("server"), I("build|creat|develop|scaffold|generat")], "build my own MCP server", "직접 MCP 서버를 만들고 싶어요"],
  [[I("azure"), I("deploy|app service|functions|container")], "deploy a web app to Azure", "웹 앱을 Azure에 배포하고 싶어"],
  [[I("aws|lambda|serverless|cloudformation")], "build a serverless backend on AWS", "AWS에서 서버리스 백엔드를 만들고 싶어요"],
  [[I("pandas|dataframe|data analysis|data analyst|exploratory")], "explore and analyze a CSV dataset with Python", "파이썬으로 CSV 데이터를 탐색하고 분석하고 싶어"],
  [[I("train|fine-?tun"), I("model|machine learning|llm|neural")], "fine-tune a language model on my own data", "내 데이터로 언어 모델을 파인튜닝하고 싶어요"],
  [[I("stock|financ|invest|trading"), I("analy|research|portfolio|market")], "research a stock and analyze its financials", "어떤 주식을 조사하고 재무 상태를 분석하고 싶어"],
  [[I("resume|\\bcv\\b|cover letter")], "tailor my resume and cover letter to a job posting", "채용 공고에 맞춰 이력서와 자기소개서를 고치고 싶어요"],
  [[I("social media|linkedin|twitter|instagram"), I("post|content|caption|campaign")], "write social media posts for a product launch", "제품 출시를 알리는 소셜 미디어 글을 쓰고 싶어"],
  [[I("market|competitor"), I("research|analy|intelligence|landscape")], "research competitors and the market landscape", "경쟁사와 시장 상황을 조사하고 싶어요"],
  [[I("docstring|code documentation|document(ing)? (the )?code|inline comment")], "add documentation comments to my code", "내 코드에 설명 주석과 문서를 달고 싶어"],
  [[I("profil|performance"), I("optimi|slow|bottleneck|latency|speed")], "find performance bottlenecks and speed up my app", "내 앱의 성능 병목을 찾아서 빠르게 만들고 싶어요"],
  [[I("react native|flutter|\\bios\\b|android|swift"), I("app")], "build a mobile app for iOS and Android", "iOS와 안드로이드용 모바일 앱을 만들고 싶어"],
  [[I("bash|shell"), I("script")], "write a reliable shell script", "믿을 만한 쉘 스크립트를 짜고 싶어요"],
  [[I("prd|product requirement|spec"), I("writ|creat|generat|draft")], "write a product requirements document", "제품 요구사항 문서를 작성하고 싶어"],
  [[I("e2e|end-to-end|playwright|cypress")], "write end-to-end browser tests", "브라우저 엔드투엔드 테스트를 작성하고 싶어요"],
  [[I("unity|godot|unreal|game")], "develop a video game", "게임을 개발하고 싶어"],
  [[I("obsidian")], "work with my Obsidian vault of notes", "옵시디언 노트 보관함을 활용하고 싶어요"],
  [[I("blog"), I("writ|post|article|content")], "write a blog post from an outline", "개요를 바탕으로 블로그 글을 쓰고 싶어"],
];
export function abCases() {
  const out = [];
  for (const [facets, en, ko] of AB) {
    out.push({ lang: "en", q: en, facets });
    out.push({ lang: "ko", q: ko, facets });
  }
  return out;
}
export function isRelevantAB(c, e) {
  const t = `${e.id} ${e.name} ${e.description ?? ""}`;
  const n = `${e.id} ${e.name}`;
  return c.facets.every((f) => (f.name ? f.re.test(n) : f.test(t)));
}
