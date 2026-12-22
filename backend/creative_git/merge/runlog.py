"""Experiment log export. Copies recorded values only; it computes no quality scores."""


def session_markdown(s: dict) -> str:
    def quote(text: str) -> str:
        return "\n".join(f"> {line}" for line in (text or "(empty)").splitlines())

    out = [
        f"# Merge session {s['id'][:7]}", "",
        f"- Status: {s['status']}",
        f"- A (base): {s['base']['message']} `{s['base']['id'][:7]}`",
        f"- B (incoming): {s['incoming']['message']} `{s['incoming']['id'][:7]}`",
        f"- Merge commit: {(s['mergedCommitId'] or 'none')[:7]}",
        f"- Created: {s['createdAt']}", "", "## Request", "", quote(s["userIntent"]), "",
    ]
    names = {a["id"]: a["number"] for a in s["attempts"]}
    for a in s["attempts"]:
        source = "MOCK" if a["isMock"] else "imported image" if a["mode"] == "import" else a["model"]
        out += [f"## Attempt {a['number']} ({a['mode']}, {a['status']})", "", f"- Source: {source}"]
        if a["parentAttemptId"]:
            out.append(f"- Revised from attempt {names[a['parentAttemptId']]}")
        if a["repeatedAttemptId"]:
            out.append(f"- Same conditions as attempt {names[a['repeatedAttemptId']]}")
        if a["workflowVersion"]:
            out += [
                f"- Workflow {a['workflowVersion']}, prompt {a['promptVersion']}, "
                f"rubric {a['rubric']['version'] if a['rubric'] else 'none'}",
                f"- Time: {a['durationMs']} ms, cost: "
                + ("unknown" if a["cost"] is None else f"${a['cost']:.4f}"),
            ]
        if a["error"]:
            out.append(f"- Error: {a['error']}")
        if a["actualPrompt"]:
            out += ["", "Prompt sent:", "", quote(a["actualPrompt"])]
        if a["evaluation"]:
            labels = {c["id"]: c["label"] for c in a["rubric"]["criteria"]}
            kind = "MOCK, not a real evaluation" if a["evaluation"]["isMock"] else "AI"
            out += ["", f"Evaluation ({kind}):", ""]
            for row in a["evaluation"]["rows"]:
                score = f" {row['score']}/5" if row.get("score") else ""
                out.append(
                    f"- {labels[row['criterionId']]}: {row['verdict']}{score}. {row['evidence']}"
                )
        elif a["status"] == "succeeded":
            out += ["", "Not evaluated."]
        if a["feedback"]:
            out += ["", "Human feedback:", ""]
            for f in a["feedback"]:
                if f["type"] == "judgment":
                    score = f", score {f['humanScore']}" if f["humanScore"] else ""
                    out.append(f"- {f['criterionId']}: {f['judgment'] or 'not reviewed'}{score}")
                else:
                    out += [f"- {f['type']}:", "", quote(f["text"]), ""]
        if a["draftNote"].strip():
            out += ["", "Unsent note:", "", quote(a["draftNote"])]
        out.append("")
    return "\n".join(out)
