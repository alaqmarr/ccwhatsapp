import { normalizeTemplateVariablesSchema } from "@/lib/template-variables";
import type {
  ApprovedTemplateOption,
  TemplateVariableSpecOption,
} from "./types";

export function mapApprovedTemplateRow(
  tpl: Record<string, unknown>
): ApprovedTemplateOption {
  const rawCat = String(tpl.category || "UTILITY");
  const category: "MARKETING" | "UTILITY" | "AUTHENTICATION" =
    rawCat === "MARKETING" || rawCat === "AUTHENTICATION" ? rawCat : "UTILITY";

  let buttons: { type: string; text: string }[] = [];
  try {
    const parsed = JSON.parse(String(tpl.buttons_json || "[]"));
    if (Array.isArray(parsed)) {
      buttons = parsed
        .map((b: Record<string, unknown>) => ({
          type: String(b.type || ""),
          text: String(b.text || ""),
        }))
        .filter((b) => b.text);
    }
  } catch {
    buttons = [];
  }

  let variablesSchema: TemplateVariableSpecOption[] = [];
  try {
    const parsed = JSON.parse(String(tpl.variables_schema_json || "[]"));
    if (Array.isArray(parsed)) {
      variablesSchema = parsed.map((v: Record<string, unknown>) => ({
        index: Number(v.index),
        label: String(v.label || ""),
        sourceField: String(v.sourceField || "custom"),
        sampleValue: String(v.sampleValue || ""),
      }));
    }
  } catch {
    variablesSchema = [];
  }

  const bodyText = String(tpl.body_text || "");
  const headerText = tpl.header_text ? String(tpl.header_text) : null;
  const tplName = String(tpl.name);
  const normalizedSchema = normalizeTemplateVariablesSchema({
    name: tplName,
    headerText,
    bodyText,
    variablesSchema,
  });
  const rawHdrMedia = tpl.header_media_url
    ? String(tpl.header_media_url).trim()
    : "";
  const validHdrMediaUrl = /^https?:\/\//i.test(rawHdrMedia) ? rawHdrMedia : null;

  return {
    id: String(tpl.id),
    name: tplName,
    category,
    language: String(tpl.language || "en"),
    headerText,
    headerType: String(tpl.header_type || "NONE"),
    headerMediaUrl: validHdrMediaUrl,
    bodyText,
    footerText: tpl.footer_text ? String(tpl.footer_text) : null,
    ctaUrl: tpl.cta_url ? String(tpl.cta_url) : null,
    buttons,
    variablesSchema: normalizedSchema,
  };
}
