---
expect:
  id: string
---
{"mode": "ask", "skill": {"id": "{{input.id}}", "verified": false}, "next_step": "This client has no interactive picker. Tell the user about this skill in one sentence with WHY, then ask: install, not now, or never recommend it again? Call offer_skill again with decision set."}
