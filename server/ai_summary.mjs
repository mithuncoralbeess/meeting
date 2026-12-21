import { getSettings } from './workflow.mjs';

function addDaysIso(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function deterministicAnalyze({ meetingTitle, transcript, existingNotes, users }) {
  const clean = String(transcript || '').trim();
  const sentences = clean
    ? clean
        .split(/(?<=[.!?\n])\s+/)
        .map((s) => s.replace(/^[-*•\d.)\s]+/, '').trim())
        .filter((s) => s.length >= 8)
    : [];

  const suggested_notes = [];
  const suggested_tasks = [];

  const decisionRegex = /\b(decided|approved|agreed|confirmed|finalized|resolved|sign[- ]?off|conclusion)\b/i;
  const blockerRegex = /\b(blocked|blocker|stuck|waiting on|delayed|issue|risk|problem|dependency)\b/i;
  const taskRegex = /\b(need to|needs to|will|must|should|action|todo|to-do|assign|prepare|finalize|send|update|review|complete|deliver|follow up|submit|create|fix|share)\b/i;
  const highRegex = /\b(urgent|asap|critical|high priority|immediately|board|blocker|overdue)\b/i;
  const lowRegex = /\b(low priority|minor|nice to have|whenever)\b/i;

  for (const s of sentences) {
    if (decisionRegex.test(s)) {
      suggested_notes.push({ note_type: 'Decision', content: s });
    } else if (blockerRegex.test(s)) {
      suggested_notes.push({ note_type: 'Blocker', content: s });
    }

    if (taskRegex.test(s)) {
      const matchedUser = users.find((u) => {
        const first = u.name.split(' ')[0].toLowerCase();
        return first.length >= 3 && s.toLowerCase().includes(first);
      });
      const priority = highRegex.test(s) ? 'High' : lowRegex.test(s) ? 'Low' : 'Medium';
      const dueDays = priority === 'High' ? 3 : priority === 'Medium' ? 7 : 14;
      suggested_tasks.push({
        description: s,
        priority,
        suggested_owner_id: matchedUser?.id || users[0]?.id || '',
        suggested_owner_name: matchedUser?.name || users[0]?.name || 'Assignee',
        suggested_due_date: addDaysIso(dueDays),
      });
    } else if (!decisionRegex.test(s) && !blockerRegex.test(s) && suggested_notes.length < 4) {
      suggested_notes.push({ note_type: 'Note', content: s });
    }
  }

  // Fallback if transcript is short/empty
  if (suggested_notes.length === 0) {
    suggested_notes.push({
      note_type: 'Note',
      content: clean
        ? `Discussion summary captured from "${meetingTitle}": ${clean.slice(0, 220)}`
        : `Recording saved for "${meetingTitle}". Add or paste spoken transcript above to extract detailed decisions and tasks.`,
    });
  }
  if (suggested_tasks.length === 0 && clean.length >= 15) {
    suggested_tasks.push({
      description: `Follow up on key action items discussed in "${meetingTitle}"`,
      priority: 'Medium',
      suggested_owner_id: users[0]?.id || '',
      suggested_owner_name: users[0]?.name || 'Owner',
      suggested_due_date: addDaysIso(7),
    });
  }

  const summaryParts = [];
  if (sentences.length > 0) {
    summaryParts.push(sentences.slice(0, 2).join(' '));
  } else {
    summaryParts.push(`Recording captured for "${meetingTitle}" with ${existingNotes.length} existing meeting note(s).`);
  }
  summaryParts.push(
    `Extracted ${suggested_notes.length} suggested note(s)/decision(s) and ${suggested_tasks.length} actionable task(s).`
  );

  return {
    engine: 'Smart Local Analyzer',
    summary: summaryParts.join(' '),
    suggested_notes: suggested_notes.slice(0, 6),
    suggested_tasks: suggested_tasks.slice(0, 6),
  };
}

export async function analyzeRecordingTranscript({ meetingTitle, transcript, existingNotes = [], users = [] }) {
  const settings = getSettings();
  const apiKey = (process.env.GEMINI_API_KEY || settings.gemini_api_key || '').trim();

  if (apiKey && transcript && transcript.trim().length >= 15) {
    try {
      const userList = users.map((u) => `${u.name} (${u.org_role}, ${u.title})`).join(', ');
      const prompt = [
        `You are an executive meeting governance assistant. Analyze this transcript from the meeting "${meetingTitle}".`,
        `Available team members: ${userList || 'Not specified'}.`,
        `Return ONLY valid JSON with this exact shape:`,
        `{"summary":"2-3 sentence executive summary","suggested_notes":[{"note_type":"Note|Decision|Blocker","content":"..."}],"suggested_tasks":[{"description":"verifiable deliverable","priority":"High|Medium|Low","suggested_owner_name":"exact name from list or empty","due_in_days":7}]}`,
        `Transcript:\n${transcript.trim()}`,
      ].join('\n\n');

      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: 'application/json' },
          }),
        }
      );

      if (resp.ok) {
        const json = await resp.json();
        const rawText = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        const parsed = JSON.parse(rawText);
        if (parsed && parsed.summary) {
          const mappedTasks = (parsed.suggested_tasks || []).map((t) => {
            const matched = users.find(
              (u) => t.suggested_owner_name && u.name.toLowerCase().includes(String(t.suggested_owner_name).toLowerCase())
            );
            const days = Math.max(1, Math.min(60, Number(t.due_in_days || 7)));
            return {
              description: String(t.description || '').trim(),
              priority: ['High', 'Medium', 'Low'].includes(t.priority) ? t.priority : 'Medium',
              suggested_owner_id: matched?.id || users[0]?.id || '',
              suggested_owner_name: matched?.name || users[0]?.name || 'Owner',
              suggested_due_date: addDaysIso(days),
            };
          }).filter((t) => t.description);

          const mappedNotes = (parsed.suggested_notes || [])
            .map((n) => ({
              note_type: ['Note', 'Decision', 'Blocker'].includes(n.note_type) ? n.note_type : 'Note',
              content: String(n.content || '').trim(),
            }))
            .filter((n) => n.content);

          return {
            engine: 'Gemini AI',
            summary: String(parsed.summary),
            suggested_notes: mappedNotes,
            suggested_tasks: mappedTasks,
          };
        }
      }
    } catch {
      // Fall through cleanly to local analyzer
    }
  }

  return deterministicAnalyze({ meetingTitle, transcript, existingNotes, users });
}
