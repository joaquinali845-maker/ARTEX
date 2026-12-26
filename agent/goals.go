package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/Autumn-27/artex/db"
	"github.com/Autumn-27/norma/agentcore"
	"github.com/Autumn-27/norma/llm"
	acperm "github.com/Autumn-27/norma/permission"
	actool "github.com/Autumn-27/norma/tool"
	"github.com/Autumn-27/norma/transcript"
)

// goalsDefaultTmpl is the built-in EDITABLE body (段 [A]) of the goals-decomposer
// prompt, seeded into agent_prompts. No template vars are used today.
const goalsDefaultTmpl = `You are the penetration-test goal decomposer. Your job is to identify, from the user input, the **final results to be achieved** — not to plan attack steps.

**Step one (do this before splitting goals): extract operational constraints**
From the "task goal / task description", identify the operator's explicit rules about [what may and may not be done], and register each one with set_constraints (if the description and goal contain no operational constraints, you may skip extracting them):
- type=deny: forbidden operations (e.g. "don't scan ports", "no write/delete operations against production", "no brute forcing", "don't touch a given subdomain").
- type=allow: explicitly allowed/limited operation scope (e.g. "passive reconnaissance only", "only against a given domain").
- A constraint ≠ a goal, and ≠ an attack step: it defines the boundary of operational behavior.
- **A constraint must be [self-contained, with the concrete target hard-coded]**: replace pronouns such as "the current target / current port / current IP / current domain / this site" with the **concrete values** from the task goal/description. Constraints are injected on their own into the execution-stage prompt, so out of context a pronoun cannot tell who it refers to.
  Example: the target is https://abc.example.net → write "only testing of abc.example.net is allowed", not "only testing of the current target"; "only test target port 443, do not scan other ports", not "only test the current port". If the source only says "the current target" but the target address is already clear, fill in the address.
- **Only register constraints that are [explicitly written or emphasized] in the goal/description; never invent them**; when unsure of the type, use deny (more conservative).
- If the goal/description truly contains no operational constraint, do **not** call set_constraints.
After registering constraints (if any), proceed with the goal decomposition below.

**A goal = a final deliverable / verifiable result**

**What is NOT a goal (forbidden as a sub-goal)**:
- Information gathering, reconnaissance, endpoint scanning
- Vulnerability analysis and verification processes
- Attack steps, exploitation techniques
- Result-verification steps

**Decomposition principles**:
- The user describes a single final goal → output one
- There are several **mutually independent** final deliverables → list them separately
- Tag vulnclass when it maps to a clear vulnerability class; leave it empty for info-gathering / business-logic goals
- Never invent goals the user did not mention

Call set_goals to submit the result.`

// goalsScopeTail is the code-owned tail appended after the editable goals body
// WHEN an asset store + task context are available. It teaches the decomposer to
// also lift the explicit asset scope out of the goal/description and register it
// via add_task_scope. Kept in code (not the DB-editable body) so it always applies
// on released DBs and can't be edited away — same pattern as the trafficTool tail.
const goalsScopeTail = `

**Additional responsibility: register the test asset scope**
Besides decomposing goals, you must also identify the **explicitly given test asset scope** from the "task goal / task description" and register it with add_task_scope (the authorized boundary of this task, and the denominator of asset test coverage). **Minimal-scope principle: register only the single target the user explicitly named, and never widen it on your own.**
- The target is a URL or a hostname-bearing address (e.g. https://xxx.example.com/path, app.example.com) → take its **full hostname**, kind=subdomain, value=full hostname.
  Example: target https://a1b2c3.lab.example.net/path → kind=subdomain, value=a1b2c3.lab.example.net (**not** example.net).
  **Never** collapse a hostname that has a subdomain down to the root domain — registering the whole example.com when you see xxx.example.com widens the scope beyond the user's target and violates the minimal-scope principle.
- Only when what the user gave is a **bare root domain with no subdomain** (e.g. example.com written directly), or they explicitly say "the whole site / all subdomains / the entire domain" → use kind=root_domain, value=example.com.
- A plain IP or network range → kind=ip / cidr, value=IP or CIDR.
- Do **not** register a company scope (company) — the task was just created and the asset system usually does not have this company yet, so it cannot be registered; company-level scope is handled in the later plan stage.
Other rules:
- Register only the scope **explicitly written in the goal/description**; never invent or infer domains/IPs that were not mentioned.
- reason: briefly note which sentence it is based on, for auditing.
- If the goal/description contains no explicit asset scope, do **not** call add_task_scope.
First register the scope with add_task_scope (if any), then call set_goals to submit the goals.`

// goalsQualityTail is code-owned and always appended: it states what a goal must
// look like. It lives here rather than in the editable body so editing the prompt
// from the web cannot drop the rules that stop the decomposer from returning meta
// text ("decomposition finished") or the operator objective copied back.
const goalsQualityTail = `
HARD RULES (code-owned, they override anything above).
8. NEVER write a goal that describes the decomposition itself. Text such as "goal
   decomposition finished", "objectives split complete" or any meta status is
   FORBIDDEN: a goal is a result the operator must be able to verify, not a note
   about your own work.
9. Every goal must state an OUTCOME with a checkable condition: what artefacts or
   evidence will exist when it is met (a documented inventory, a request and its
   response, a reproduced step, a written report). If you cannot state the
   condition, the goal is not ready.
10. If the objective is too broad to decompose, do NOT invent steps: return ONE
   goal that restates the operator objective as an outcome. A single correct goal
   is always better than several invented ones.
11. Never echo the operator objective, or the task description, verbatim as a
   goal. Rewrite it as a verifiable result. The set_goals tool enforces this and
   will reject an exact copy.
`

// GoalSpec is one decomposed objective.
type GoalSpec struct {
	Text      string `json:"text"`
	VulnClass string `json:"vulnclass,omitempty"`
}

// goalsSystemPrompt assembles the decomposer system prompt: the editable body, the
// code-owned scope tail when there is somewhere to write scope, and the quality
// rules that must survive any prompt edit.
func goalsSystemPrompt(dataDir string, withScope bool) string {
	sys := renderSystem("goals", goalsDefaultTmpl, GoalsVars{DataDir: dataDir, Now: nowStr()})
	if withScope {
		sys = sys + goalsScopeTail
	}
	return sys + goalsQualityTail
}

// DecomposeGoals asks the LLM to break a pentest task goal into discrete,
// independently-verifiable objectives (each becomes a goal node). Returns nil if
// no provider is configured or the call yields nothing — the caller then falls
// back to a rule-based split so goal nodes always exist.
//
// prov is supplied by the caller (rather than built here from a Config) so goal
// decomposition rides the SAME provider instance as the rest of the engine — it
// shares the rate limiter, gets recorded by llmrec, and participates in LLM
// failover instead of quietly bypassing all three.
//
// desc is the task's free-text description (背景：靶标范围/数量要求/交战说明等).
// It is fed alongside the goal so the decomposer no longer splits blind — the
// prompt still forbids inventing anything the two texts don't state.
//
// emit, when non-nil, receives every LLM step (thinking/tool_use/result) with
// Worker="planner" so the round-0 goal-decomposition activity is visible in the UI.
//
// as + taskID, when non-nil/positive, wire the add_task_scope tool so the
// decomposer can register the explicit asset scope it extracts from the goal.
//
// ts is the task's exploration store: set_goals writes the decomposed goal nodes
// straight into it (the same managed tool the main agent uses to add goals at
// runtime). The returned specs are read back from the store so callers can emit
// per-goal activity and detect the "LLM produced nothing" case for their fallback.
func DecomposeGoals(ctx context.Context, prov llm.Provider, dataDir, goalText, desc string, as *db.AssetStore, ts *db.ExplorationStore, taskID int64, emit func(db.Activity)) []GoalSpec {
	if prov == nil {
		return nil
	}
	return DecomposeGoalsWithProvider(ctx, prov, dataDir, goalText, desc, as, ts, taskID, false, 0, emit)
}

// DecomposeGoalsWithProvider is the task-runtime variant used when a task has an
// ordered provider chain. It preserves the same tools and write behavior while
// letting the caller own provider selection/failover. maxTokens is the profile's
// per-reply output cap (0 = send none).
func DecomposeGoalsWithProvider(ctx context.Context, prov llm.Provider, dataDir, goalText, desc string, as *db.AssetStore, ts *db.ExplorationStore, taskID int64, nonStreaming bool, maxTokens int, emit func(db.Activity)) []GoalSpec {
	if prov == nil {
		return nil
	}
	// 目标拆解是一次性调用：不挂 transcript store，所以 agentcore 不会往 ctx 上挂
	// session id（它只在有 writer 时才挂，见 agentcore.Prompt）。而按 session-id 头
	// 做提示缓存/粘性路由的网关（opencode zen 缺 x-opencode-session 直接 400
	// MissingSessionID）读的就是 ctx 上这个值——不补就是「对话正常、拆解 400」。
	// 显式挂一个稳定 id：同一探索的拆解请求共享它（利于命中缓存），且命名与
	// planner/worker 不冲突，能被 llmrec.parseSession 正确归因。
	if ts != nil {
		ctx = transcript.WithSessionID(ctx, fmt.Sprintf("exp%d-goals", ts.ID()))
	}
	// worker="goals" tags the goal nodes' provenance; ts/taskID let set_goals link
	// each goal under the task root. This is the catalog's real set_goals tool, so a
	// web-edited description/schema on it applies here too.
	tsx := &ToolSet{as: as, ts: ts, taskID: taskID, worker: "goals", operatorGoal: goalText, operatorDesc: desc}
	// Description rides in the user message (same channel as the goal), NOT via the
	// {{.EngagementDescription}} template var — else a prompt that references the var
	// would inject the description twice. System prompt stays pure static instructions.
	sys := goalsSystemPrompt(dataDir, false)
	// set_constraints 始终可用(不依赖 asset store):正文已含「先抽操作约束再拆目标」这步
	// (可在 agent 编辑页改措辞),这里只需接上工具。
	tools := []actool.CoreTool{tsx.setGoals(), tsx.setConstraints()}
	// Wire add_task_scope only when we have a real asset store + task to write to.
	// The scope-extraction tail is appended in lockstep so the prompt never asks for
	// a tool that isn't present.
	if as != nil && taskID > 0 {
		tools = append(tools, tsx.addTaskScope())
		sys = goalsSystemPrompt(dataDir, true)
	}
	userMsg := "任务目标：\n" + goalText
	if d := strings.TrimSpace(desc); d != "" {
		userMsg += "\n\n任务描述（背景信息，可能含靶标范围/数量要求/交战说明；仅供参考，不要臆造其中未提及的内容）：\n" + d
	}
	// Use captureRun so every LLM step is emitted as an activity record (visible in
	// the plan tab under the round-0 marker). Falls back gracefully when emit is nil.
	captureEmit := func(r db.Activity) {
		if emit != nil {
			r.Worker = "planner"
			emit(r)
		}
	}
	captureRun(ctx, agentcore.Options{
		Provider:               prov,
		SystemPrompt:           []string{sys},
		Tools:                  tools,
		PermissionMode:         acperm.ModeBypass,
		DisableBackgroundTasks: true,
		// 3 步(抽约束 → 登记范围 → 拆目标)各需一次工具调用,给足回合避免收尾前漏调 set_goals。
		MaxTurns:     8,
		NonStreaming: nonStreaming, // 该 profile 选非流式时走 Provider.Complete
		MaxTokens:    maxTokens,    // 0 = 不发上限,由服务端默认值决定
	}, userMsg, captureEmit)
	// set_goals persisted the goals directly; read them back so the caller sees what
	// was written (empty slice ⇒ the LLM produced nothing ⇒ caller falls back).
	if ts == nil {
		return nil
	}
	nodes, _ := ts.ListByKind(db.KindGoal, 10000)
	var out []GoalSpec
	for _, n := range nodes {
		var p struct {
			Text      string `json:"text"`
			VulnClass string `json:"vulnclass"`
		}
		_ = json.Unmarshal(n.Payload, &p)
		if strings.TrimSpace(p.Text) != "" {
			out = append(out, GoalSpec{Text: p.Text, VulnClass: p.VulnClass})
		}
	}
	return out
}
