import {
  BlueprintSchema,
  runBlueprintSpoilerCheck,
  type Blueprint,
  type BlueprintPatch,
  type SeatSpec,
  type SpoilerCheckReport
} from "@cc-onboarding/shared";

function insertGuardrailIntoPrompt(promptMarkdown: string, guardrailText: string): string {
  const cleanLine = guardrailText.trim().replace(/^[-\d.\s]+/, "");
  if (!cleanLine || promptMarkdown.includes(cleanLine)) {
    return promptMarkdown;
  }

  const rulesHeader = "## 【对话准则】";
  const handoffHeader = "## 【切换与升级条件】";
  const rulesIdx = promptMarkdown.indexOf(rulesHeader);
  if (rulesIdx === -1) {
    return `${promptMarkdown.trim()}\n\n${rulesHeader}\n- ${cleanLine}\n`;
  }

  const handoffIdx = promptMarkdown.indexOf(handoffHeader, rulesIdx + rulesHeader.length);
  if (handoffIdx === -1) {
    return `${promptMarkdown.trim()}\n- ${cleanLine}\n`;
  }

  const beforeHandoff = promptMarkdown.slice(0, handoffIdx).trimEnd();
  const fromHandoff = promptMarkdown.slice(handoffIdx);
  return `${beforeHandoff}\n- ${cleanLine}\n\n${fromHandoff}`;
}

function syncAvailableToolsSection(seat: SeatSpec, allTools: Blueprint["tools"]): string {
  const toolsHeader = "## 【可用工具】";
  const rulesHeader = "## 【对话准则】";
  const startIdx = seat.promptMarkdown.indexOf(toolsHeader);
  const endIdx = seat.promptMarkdown.indexOf(rulesHeader);
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    return seat.promptMarkdown;
  }

  const toolByName = new Map(allTools.map((t) => [t.name, t]));
  const toolLines =
    seat.toolNames.length === 0
      ? ["- 当前坐席不直接调用业务写操作工具，仅做分诊与礼貌引导。"]
      : seat.toolNames.map((name) => {
          const spec = toolByName.get(name);
          return `- \`${name}\`：${spec?.description ?? "执行对应业务核查与登记"}`;
        });

  const before = seat.promptMarkdown.slice(0, startIdx);
  const after = seat.promptMarkdown.slice(endIdx);
  return `${before}${toolsHeader}\n${toolLines.join("\n")}\n\n${after}`;
}

export interface ApplyPatchesResult {
  blueprint: Blueprint;
  spoilerReport: SpoilerCheckReport;
  appliedCount: number;
}

export function applyBlueprintPatches(
  sourceBlueprint: Blueprint,
  patches: BlueprintPatch[],
  nextVersion?: string
): ApplyPatchesResult {
  const cloned: Blueprint = structuredClone(sourceBlueprint);
  const validToolNames = new Set(cloned.tools.map((t) => t.name));
  let appliedCount = 0;

  for (const patch of patches) {
    switch (patch.op) {
      case "update_seat_prompt": {
        const seat = cloned.seats.find((s) => s.id === patch.seatId);
        if (seat && patch.promptMarkdown.trim().length > 0) {
          seat.promptMarkdown = patch.promptMarkdown;
          appliedCount++;
        }
        break;
      }
      case "update_seat_criteria": {
        const seat = cloned.seats.find((s) => s.id === patch.seatId);
        if (seat) {
          seat.decisionCriteria = patch.decisionCriteria;
          if (patch.keywords) {
            seat.keywords = Array.from(new Set(patch.keywords.map((k) => k.trim()).filter(Boolean)));
          }
          appliedCount++;
        }
        break;
      }
      case "update_seat_tools": {
        const seat = cloned.seats.find((s) => s.id === patch.seatId);
        if (seat) {
          seat.toolNames = Array.from(
            new Set(patch.toolNames.filter((name) => validToolNames.has(name)))
          );
          seat.promptMarkdown = syncAvailableToolsSection(seat, cloned.tools);
          appliedCount++;
        }
        break;
      }
      case "update_router_config": {
        cloned.routerConfig = {
          ...cloned.routerConfig,
          ...patch.patch
        };
        appliedCount++;
        break;
      }
      case "update_tool_description": {
        const tool = cloned.tools.find((t) => t.name === patch.toolName);
        if (tool) {
          tool.description = patch.description;
          appliedCount++;
        }
        break;
      }
      case "add_guardrail": {
        const seat = cloned.seats.find((s) => s.id === patch.seatId);
        if (seat) {
          const updated = insertGuardrailIntoPrompt(seat.promptMarkdown, patch.guardrailText);
          if (updated !== seat.promptMarkdown) {
            seat.promptMarkdown = updated;
            appliedCount++;
          }
        }
        break;
      }
    }
  }

  cloned.version = nextVersion ?? `${sourceBlueprint.version}-patched`;
  cloned.updatedAt = new Date().toISOString();

  const validated = BlueprintSchema.parse(cloned);
  const spoilerReport = runBlueprintSpoilerCheck(validated);

  return {
    blueprint: validated,
    spoilerReport,
    appliedCount
  };
}
