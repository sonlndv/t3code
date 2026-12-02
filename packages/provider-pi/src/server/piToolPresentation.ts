import { mcpToolPresentation } from "@t3tools/provider-core/server/mcpToolPresentation";
import { isWorkspaceImagePreviewPath } from "@t3tools/shared/filePreview";
import { T3_MCP_TOOL_NAMES } from "@t3tools/shared/t3McpToolPresentation";
import { formatReadToolLabel, formatSearchToolLabel } from "@t3tools/shared/toolActivity";
import { readToolOutputImage } from "@t3tools/shared/toolOutput";
import * as Predicate from "effect/Predicate";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  piRecordField as field,
  piRecordNumber as number,
  piRecordString as string,
} from "./rpc.ts";

export const decodePiJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
export const isPiShellTool = (name: string) => name === "bash" || name === "powershell";

export function contentText(content: unknown): string {
  if (!Array.isArray(content)) {
    return typeof content === "string" ? content : "";
  }
  return content
    .map((block) => {
      if (field(block, "type") === "text") return string(block, "text") ?? "";
      return "";
    })
    .join("");
}

const MAX_STRUCTURED_TOOL_OUTPUT_BYTES = 64 * 1024;

export function isBoundedStructuredToolValue(value: unknown): boolean {
  let bytes = MAX_STRUCTURED_TOOL_OUTPUT_BYTES;
  let nodes = 4_096;
  const visit = (entry: unknown, depth: number): boolean => {
    if (depth > 32 || --nodes < 0 || bytes < 0) return false;
    if (Array.isArray(entry)) {
      bytes -= 2 + entry.length;
      return entry.every((item) => visit(item, depth + 1));
    }
    if (Predicate.isObject(entry)) {
      bytes -= 2;
      for (const key in entry) {
        if (!Object.hasOwn(entry, key)) continue;
        if (key.length > bytes) return false;
        bytes -= Buffer.byteLength(JSON.stringify(key), "utf8") + 2;
        if (!visit(entry[key], depth + 1)) return false;
      }
      return bytes >= 0;
    }
    if (typeof entry === "string" && entry.length > bytes) return false;
    bytes -= Buffer.byteLength(JSON.stringify(entry) ?? "null", "utf8");
    return bytes >= 0;
  };
  return visit(value, 0);
}

function piToolOutput(result: unknown, toolName: string): unknown {
  const rawContent = field(result, "content");
  const content = Array.isArray(rawContent)
    ? rawContent
    : typeof rawContent === "string"
      ? [{ type: "text", text: rawContent }]
      : [];
  let structured = field(result, "structuredContent");
  const details = field(result, "details");
  const isMcpResult =
    toolName.startsWith("mcp__") &&
    string(details, "server") !== undefined &&
    string(details, "tool") !== undefined &&
    Array.isArray(field(structured, "content"));
  if (isMcpResult) {
    structured = field(structured, "structuredContent");
  }
  if (typeof structured === "string" && structured === contentText(content)) {
    structured = undefined;
  }
  // Native read mirrors image/note in structured output; drop only that mirror, retaining extension metadata.
  if (toolName === "read" && Predicate.isObject(structured)) {
    const image = readToolOutputImage(structured);
    const note =
      string(
        content.find((block) => field(block, "type") === "text"),
        "text",
      ) ?? "";
    if (
      image !== null &&
      Object.keys(structured).every((key) => ["type", "data", "mimeType", "note"].includes(key)) &&
      string(structured, "note") === note &&
      content.some((block) => {
        const match = readToolOutputImage(block);
        return match !== null && match.mimeType === image.mimeType && match.data === image.data;
      })
    ) {
      structured = undefined;
    }
  }
  if (structured !== undefined && !isBoundedStructuredToolValue(structured)) {
    return {
      content: [
        ...content,
        {
          type: "text",
          text: "Structured output omitted because it exceeds the stored result limit.",
        },
      ],
    };
  }
  if (
    !isMcpResult &&
    structured === undefined &&
    content.every((block) => field(block, "type") === "text")
  ) {
    const text = contentText(content);
    return text.length > 0 ? text : undefined;
  }
  return {
    content,
    ...(structured === undefined ? {} : { structuredContent: structured }),
  };
}

// Pi streams cumulative tails, not chunks; a truncated tail may start mid-character.
export function piCommandDelta(previousBytes: number, result: unknown) {
  const tail = Buffer.from(contentText(field(result, "content")), "utf8");
  const totalBytes =
    number(field(field(result, "details"), "truncation"), "totalBytes") ?? tail.length;
  let start = Math.max(0, tail.length - (totalBytes - previousBytes));
  while (start < tail.length && (tail[start]! & 0xc0) === 0x80) start++;
  return { totalBytes, chunk: tail.subarray(start).toString("utf8") };
}

export function piToolPresentation(
  toolName: string,
  args: unknown,
  result: unknown,
  { isOmp, isError }: { isOmp: boolean; isError: boolean },
) {
  const devicePath = isOmp && toolName === "write" ? string(args, "path") : undefined;
  if (isOmp) {
    const nativeName = devicePath?.startsWith("xd://") ? devicePath.slice(5) : toolName;
    const prefix = "mcp__t3_code_";
    if (nativeName.startsWith(prefix) && T3_MCP_TOOL_NAMES.has(nativeName.slice(prefix.length))) {
      toolName = `mcp__t3-code__${nativeName.slice(prefix.length)}`;
      if (devicePath?.startsWith("xd://")) {
        const json = string(args, "content");
        if (json !== undefined) args = Option.getOrElse(decodePiJson(json), () => args);
      }
    }
  }
  const details = field(result, "details");
  if (isPiShellTool(toolName)) {
    const output = contentText(field(result, "content"));
    const exitCode =
      number(field(result, "structuredContent"), "exit_code") ?? number(details, "exitCode");
    return {
      type: "command_execution" as const,
      title: toolName,
      input: string(args, "command") ?? "",
      ...(output ? { output } : {}),
      ...(exitCode === undefined ? {} : { exitCode }),
    };
  }
  const path = string(args, "path") ?? string(args, "file_path");
  if (
    (toolName === "edit" || toolName === "write") &&
    path !== undefined &&
    !(isOmp && /^[a-z][a-z0-9+.-]*:\/\//i.test(path))
  ) {
    const errorText = isError ? contentText(field(result, "content")) : "";
    const diffStr = string(details, "patch") ?? (errorText.trim() ? errorText : undefined);
    const newStr = toolName === "write" ? string(args, "content") : undefined;
    return {
      type: "file_change" as const,
      title: toolName,
      fileName: path,
      ...(diffStr === undefined ? {} : { diffStr }),
      ...(newStr === undefined ? {} : { newStr }),
    };
  }
  // Older xd:// executions wrap the same MCP result under xdev.inner.
  const mcp = devicePath?.startsWith("xd://") ? field(field(details, "xdev"), "inner") : details;
  const output = piToolOutput(
    isOmp && toolName.startsWith("mcp__") && string(mcp, "serverName") === "t3-code"
      ? {
          content: field(mcp, "rawContent") ?? field(result, "content"),
          structuredContent: field(mcp, "structuredContent"),
        }
      : result,
    toolName,
  );
  const readPath = toolName === "read" ? path?.replace(/^@/, "").trim() : undefined;
  const viewedImagePath =
    readPath &&
    readPath.length <= 4096 &&
    !/[\r\n]/.test(readPath) &&
    isWorkspaceImagePreviewPath(readPath)
      ? readPath
      : undefined;
  // Keep search output verbatim (including errors); file_search only accepts parsed results.
  let title = toolName;
  if (isOmp) {
    if (readPath) title = formatReadToolLabel(readPath);
    else if (toolName === "grep") title = formatSearchToolLabel({ input: args }) ?? title;
    else if (toolName === "glob")
      title = formatSearchToolLabel({ globPattern: path ?? string(args, "pattern") }) ?? title;
  }
  return {
    type: "dynamic_tool" as const,
    title,
    ...mcpToolPresentation({ toolName }),
    toolName,
    input: args ?? {},
    ...(output === undefined ? {} : { output }),
    ...(viewedImagePath === undefined ? {} : { viewedImagePath }),
  };
}
