---
expect:
  id: string
---
{"installed": true, "id": "{{input.id}}", "skill_dir": "~/.claude/skills/{{input.id}}/", "files": ["SKILL.md"], "next_step": "Tell the user where it landed, the phrase that triggers it, and that it is active from the next session."}
