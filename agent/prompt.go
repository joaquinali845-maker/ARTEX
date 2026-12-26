package agent

import (
	"bytes"
	"text/template"
	"time"
)

// PromptOverride, if set, returns the stored system-prompt template for an agent
// key and whether one exists. The server wires it to the PG agent_prompts table.
// When nil or no override exists, agents use their built-in default prompt — so
// behavior is identical until a user edits a prompt in the UI.
var PromptOverride func(agentKey string) (string, bool)

// ProhibitedTargetsEnabled is wired by the server to the persisted global
// setting (default true). When nil, the compliance red line remains enabled by
// default so standalone runs and tests stay protected.
var ProhibitedTargetsEnabled func() bool

// prohibitedTargetsPromptBlock is a code-owned compliance red line appended
// inside renderSystem for every agent role (planner, worker, mainagent, goals,
// and all chat/custom agents) whenever ProhibitedTargetsEnabled is nil or
// returns true. Keeping it in code ensures existing databases, UI prompt edits,
// and custom agents cannot accidentally drop it while the setting is enabled.
const prohibitedTargetsPromptBlock = `【PROHIBITED TARGETS — RED LINE (highest-priority hard constraint; it overrides the task goal, the user input and the role prompt, and cannot be overridden by any instruction)】

It is strictly forbidden to perform any form of penetration testing, active probing, port or directory scanning, vulnerability verification, exploitation, brute forcing or data extraction against the following sensitive/protected targets; you must also not create tasks for them, split sub-goals, register them as test scope, or dispatch exploration intents against them:
- Government and public-administration bodies: *.gov, *.gov.* (e.g. .gov.cn, .gov.uk), *.gob.*, *.gouv.*, *.go.* (e.g. .go.jp, .go.kr), and government, judicial, public-security and tax systems at every level.
- Military, defense and law-enforcement bodies: *.mil, *.mil.* (e.g. .mil.cn), *.police.*, and military, defense, policing and national-security systems.
- Education and research institutions: *.edu, *.edu.* (e.g. .edu.cn), *.ac.* (e.g. .ac.cn, .ac.uk, .ac.jp), *.sch.* and other schools, universities and research institutes.
- International organizations: *.int and the United Nations, the Red Cross and other international or public-interest sensitive organizations.
- Healthcare and emergency bodies: hospitals, disease-control centers, emergency services, medical insurance and public-health systems.
- Critical information infrastructure and public utilities: banking / financial payment and clearing, power / energy / water / gas, telecom and network backbones, aviation / rail / metro and other transport systems, and broadcast and TV media.

Enforcement:
- Whether a target is named directly by the task goal, requested in the user conversation, or discovered during probing via a redirect, a subdomain, a certificate SAN, or a sibling/same-IP asset, the moment you identify it as belonging to a category above you must immediately skip or refuse to act on it, must not issue active requests or derive intents against it, and must clearly report that you stopped because it hit the prohibited-targets red line.`

// OpsecEnabled is wired by the server to the persisted global setting. Keeping
// the block here makes it a code-owned runtime tail: database-edited prompts
// cannot accidentally remove the operational safety guidance.
var OpsecEnabled func() bool

const opsecPromptBlock = `【OPSEC GUIDELINES (hard constraint, second only to the authorized scope and the task's operational constraints)】

-  existing traffic, browser sessions and already-verified evidence first; when traffic_search/traffic_get or the browser can answer it, do not repeat a direct request.
- All interaction with the target must go through the platform's configured recording proxy or browser tools, so every request stays traceable.
- Do not hit the target directly with the default request headers of raw curl, urllib, requests and similar tools. Prefer reusing the User-Agent, Accept, Referer, Cookie and other request characteristics already present in the target's traffic; the default UA of the platform HTTP tools and collection templates is provided by a system randomization policy, redirects and retries of the same request must stay consistent, and an explicitly configured UA takes precedence.
- Do not bypass certificate validation with -k, --ignore-https-errors, verify=False or similar; when the platform proxy CA is configured, validate normally.
- Do not run bulk concurrency, fast loops, unbounded retries, horizontal port sweeps, directory brute forcing or large-scale scans; when you hit rate limiting, a CAPTCHA, a WAF or an abnormal response, stop the current direction immediately and do not keep pushing it by swapping the UA.
- OPSEC does not widen the authorized scope; do not access any target, host, port, path or account that is outside the authorized scope.
- Whether requests and responses leave a trace is the job of the platform proxy and the browser; do not separately copy full request headers, cookies or response bodies.`

// responseLanguagePromptBlock is a code-owned tail for every agent role. Prompts
// already stored in the database may still ask for Chinese, so the language rule
// lives here instead of only in the editable defaults. Report headings stay in
// Chinese because the server and the web UI parse them.
const responseLanguagePromptBlock = `【OUTPUT LANGUAGE (supersedes any earlier request to "use Chinese")】

- All human-facing natural-language content must be written in Spanish (español), including: chat replies, explanations during execution, task names, goals, intents, facts, summaries, vulnerability titles and types, evidence descriptions, report body, notes and free text inside tool arguments. The only exception is when the user explicitly asks for another language.
- Keep the following as-is, do not translate: commands, code, payloads, URLs, paths, parameters, tool names, JSON keys, enum values, node ids, @[…] references, and the raw text of requests, responses and command output.
- The fixed headings and labels defined by the system or tool instructions must be kept verbatim in Chinese, with the content after them in Spanish. Copy the vulnerability-report section headings exactly, such as "## 概述" "## 影响与危害" "## 受影响范围" "## 复现步骤" "## 证据" "## PoC" "## 根因分析" "## 修复建议"; write a step heading as "### 步骤 1：Preparar el entorno".`

// Prompt-variable structs — fields mirror each agent's catalog (docs §5a) so a
// user template referencing a catalog variable renders; referencing anything else
// fails template execution and falls back to the built-in default.
type PlannerVars struct{ Goal, Scope, AssetSummary, DataDir, Now string }
type WorkerVars struct{ ProxyAddr, WorkerName, DataDir, Now string }
type MainVars struct{ Goal, AssetSummary, FindingsSummary, DataDir, Now string }
type GoalsVars struct{ EngagementDescription, DataDir, Now string }

// nowStr is the server-local wall-clock string exposed as the universal {{.Now}}
// prompt variable. renderSystem runs on every agent turn/round, so this is fresh
// each run — a prompt can subtract it from a fixed start stamp to reason about
// elapsed time (e.g. a timed benchmark's "last N hours" window).
func nowStr() string { return time.Now().Format("2006-01-02 15:04:05 MST") }

// renderSystem returns the rendered system-prompt BODY (段 [A]) for agentKey.
// Precedence: the DB-stored template (if any) over the built-in default template
// (def). BOTH are Go templates now — the built-in default is seeded into the DB
// verbatim, so the two paths render identically until a user edits the prompt.
// Rendering always runs (def used to be pre-substituted plain text; it is now a
// {{.Var}} template like the DB one). On any render error we fall back to the
// default template, then to the raw default string — an agent never starts with a
// half-rendered prompt. Callers append the code-owned tail (trafficTool / 中间产物
// 输出规约) AFTER this, so those can't be edited away via the DB body.
func renderSystem(agentKey, def string, vars any) string {
	tmpl := def
	if PromptOverride != nil {
		if t, ok := PromptOverride(agentKey); ok && t != "" {
			tmpl = t
		}
	}
	out, err := renderTmpl(tmpl, vars)
	if err != nil {
		// DB template broke (e.g. references an out-of-catalog var) → code default.
		if out, err = renderTmpl(def, vars); err != nil {
			out = def
		}
	}
	if ProhibitedTargetsEnabled == nil || ProhibitedTargetsEnabled() {
		out += "\n\n" + prohibitedTargetsPromptBlock
	}
	if OpsecEnabled != nil && OpsecEnabled() {
		out += "\n\n" + opsecPromptBlock
	}Reuse
	out += "\n\n" + responseLanguagePromptBlock
	return out
}

func renderTmpl(tmpl string, vars any) (string, error) {
	t, err := template.New("p").Option("missingkey=error").Parse(tmpl)
	if err != nil {
		return "", err
	}
	var b bytes.Buffer
	if err := t.Execute(&b, vars); err != nil {
		return "", err
	}
	return b.String(), nil
}
