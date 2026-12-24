import { z } from 'zod';

import { opaqueIdSchema } from '../domain/index.js';

import { MissionError } from './errors.js';
import {
  MISSION_MAX_INPUT_BYTES,
  MISSION_MAX_PROMPT_LENGTH,
  MISSION_MAX_TASKS,
  missionPlanSchema,
  type MissionInputFormat,
  type MissionPlan,
} from './types.js';

const jsonMissionSchema = z.strictObject({
  schemaVersion: z.literal(1),
  title: z.string().min(1).max(200).optional(),
  tasks: z
    .array(
      z.strictObject({
        id: opaqueIdSchema.optional(),
        title: z.string().min(1).max(200),
        prompt: z.string().min(1).max(MISSION_MAX_PROMPT_LENGTH).optional(),
      }),
    )
    .min(1)
    .max(MISSION_MAX_TASKS),
});

const MARKDOWN_CHECK = /^\s*[-*]\s+\[([ xX])\]\s+(.+?)\s*$/;
const MARKDOWN_HEADING = /^#\s+(.+?)\s*$/;
// Only the generated Tnnn namespace is explicit in Markdown so "Fix: crash" stays a title.
const EXPLICIT_ID = /^(T\d{1,3}):\s+(.+)$/;
const CONTINUATION = /^(?: {2,}|\t)(.*)$/;

const invalid = (message: string): MissionError => new MissionError('invalid-input', message);

const assertText = (text: string): void => {
  if (text.length === 0) throw invalid('mission input is empty');
  if (Buffer.byteLength(text, 'utf8') > MISSION_MAX_INPUT_BYTES) {
    throw invalid('mission input exceeds the 256 KiB boundary');
  }
  if (text.includes('\0')) throw invalid('mission input must not contain NUL bytes');
};

const uniquePlan = (title: string, tasks: MissionPlan['tasks']): MissionPlan => {
  const seen = new Set<string>();
  const folded = new Set<string>();
  for (const task of tasks) {
    const key = task.id.toLowerCase();
    if (seen.has(task.id) || folded.has(key)) {
      throw invalid(`mission task id ${task.id} is duplicated case-insensitively`);
    }
    seen.add(task.id);
    folded.add(key);
  }
  const parsed = missionPlanSchema.safeParse({ schemaVersion: 1, title, tasks });
  if (!parsed.success) {
    throw invalid(
      parsed.error.issues
        .slice(0, 5)
        .map((issue) => `${issue.path.join('.') || '$'}: ${issue.message}`)
        .join('; '),
    );
  }
  return parsed.data;
};

const parseJson = (text: string): MissionPlan => {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw invalid('mission input is not valid JSON');
  }
  const parsed = jsonMissionSchema.safeParse(raw);
  if (!parsed.success) {
    throw invalid(
      parsed.error.issues
        .slice(0, 5)
        .map((issue) => `${issue.path.join('.') || '$'}: ${issue.message}`)
        .join('; '),
    );
  }
  const used = new Set<string>();
  const reserved = new Set(
    parsed.data.tasks.flatMap((task) => (task.id === undefined ? [] : [task.id.toLowerCase()])),
  );
  let sequence = 0;
  const tasks = parsed.data.tasks.map((task) => {
    let id = task.id;
    if (id === undefined) {
      do {
        sequence += 1;
        id = `T${sequence.toString().padStart(3, '0')}`;
      } while (used.has(id.toLowerCase()) || reserved.has(id.toLowerCase()));
    }
    if (used.has(id.toLowerCase())) {
      throw invalid(`mission task id ${id} is duplicated case-insensitively`);
    }
    used.add(id.toLowerCase());
    return {
      id,
      title: task.title.trim(),
      prompt: (task.prompt ?? task.title).trim(),
    };
  });
  return uniquePlan(parsed.data.title?.trim() ?? 'Mission', tasks);
};

const parseMarkdown = (text: string): MissionPlan => {
  const lines = text.split(/\r?\n/);
  let title: string | undefined;
  const drafts: { id: string | undefined; title: string; body: string[] }[] = [];
  let current: { id: string | undefined; title: string; body: string[] } | undefined;

  for (const line of lines) {
    const heading = MARKDOWN_HEADING.exec(line);
    if (heading !== null && current === undefined && drafts.length === 0) {
      title = heading[1]?.trim();
      continue;
    }
    const check = MARKDOWN_CHECK.exec(line);
    if (check !== null) {
      if (check[1] !== ' ') {
        throw invalid('checked mission items are not executable; use unchecked items only');
      }
      const raw = check[2]?.trim();
      if (raw === undefined || raw.length === 0) throw invalid('mission item has no title');
      const explicit = EXPLICIT_ID.exec(raw);
      const taskTitle = (explicit?.[2] ?? raw).trim();
      if (taskTitle.length === 0) throw invalid('mission item has no title');
      const draft: { id: string | undefined; title: string; body: string[] } = {
        id: explicit?.[1],
        title: taskTitle,
        body: [],
      };
      drafts.push(draft);
      current = draft;
      continue;
    }
    const continuation = CONTINUATION.exec(line);
    if (continuation !== null && current !== undefined) {
      const value = continuation[1] ?? '';
      if (value.trim().length > 0) current.body.push(value.trim());
    }
  }

  if (drafts.length === 0) throw invalid('mission Markdown contains no checklist items');
  const used = new Set<string>();
  const reserved = new Set(
    drafts.flatMap((draft) => (draft.id === undefined ? [] : [draft.id.toLowerCase()])),
  );
  let sequence = 0;
  const tasks = drafts.map((draft) => {
    let id = draft.id;
    if (id === undefined) {
      do {
        sequence += 1;
        id = `T${sequence.toString().padStart(3, '0')}`;
      } while (used.has(id.toLowerCase()) || reserved.has(id.toLowerCase()));
    }
    if (used.has(id.toLowerCase())) {
      throw invalid(`mission task id ${id} is duplicated case-insensitively`);
    }
    used.add(id.toLowerCase());
    const prompt = [draft.title, ...draft.body].join('\n');
    return { id, title: draft.title, prompt };
  });
  return uniquePlan(title ?? 'Mission', tasks);
};

/** Parses the exact input bytes into a stable plan. Format is explicit; nothing is inferred. */
export const parseMissionInput = (format: MissionInputFormat, text: string): MissionPlan => {
  assertText(text);
  return format === 'json' ? parseJson(text) : parseMarkdown(text);
};
