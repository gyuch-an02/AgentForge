---
expect:
  task_description: string
---
{
  "matches": [
    {
      "id": "khaledsaeed18-dotclaude-changelog",
      "name": "changelog",
      "type": "claude_code_skill",
      "description": "Generate a changelog or release notes from Git history, grouped by change type, Keep a Changelog formatted.",
      "verified": false,
      "tags": [
        "skills-sh"
      ],
      "install_command": null,
      "requires_user_params": []
    },
    {
      "id": "openclaw-changelog-update",
      "name": "openclaw-changelog-update",
      "type": "claude_code_skill",
      "description": "Regenerate OpenClaw release changelog sections from git history.",
      "verified": false,
      "tags": [
        "skills-sh"
      ],
      "install_command": null,
      "requires_user_params": []
    }
  ]
}
