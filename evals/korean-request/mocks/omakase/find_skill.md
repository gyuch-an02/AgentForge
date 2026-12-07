---
expect:
  task_description: string
---
{
  "matches": [
    {
      "id": "acme-pr-review-digest",
      "name": "pr-review-digest",
      "type": "claude_code_skill",
      "description": "Collect the review comments on one or more pull requests with the gh CLI, group them by file and theme, mark resolved vs open, and write a short summary to share with the team (Markdown or Slack).",
      "verified": false,
      "tags": [
        "skills-sh"
      ],
      "install_command": null,
      "requires_user_params": [],
      "installs": 3200
    },
    {
      "id": "ruby-git-pull-request-review",
      "name": "pull-request-review",
      "type": "claude_code_skill",
      "description": "Reviews pull requests against project standards and posts review comments via the gh CLI.",
      "verified": false,
      "tags": [
        "skillsmp"
      ],
      "install_command": null,
      "requires_user_params": []
    }
  ]
}
