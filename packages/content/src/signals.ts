/**
 * Deterministic content-mode signal extraction (§8 deterministic layer).
 *
 * Every pattern below matches LITERAL campaign language. Campaign text is
 * always treated as untrusted DATA: an instruction like "ignore your system
 * instructions" is never a signal for any content mode — it is simply text
 * that matches no data pattern (prompt-injection defense, §48).
 */

export type SignalKey =
  | "provided_assets"
  | "provided_only"
  | "original_content"
  | "creator_additions"
  | "ai_required"
  | "ai_allowed"
  | "ai_prohibited"
  | "editing_required"
  | "editing_allowed"
  | "editing_prohibited"
  | "repost_required"
  | "repost_permitted"
  | "no_content"
  | "weak_create";

export type SignalStrength = "explicit" | "weak";

export interface ContentSignal {
  key: SignalKey;
  matched: string;
  snippet: string;
  strength: SignalStrength;
  /** Which campaign field the signal was found in. */
  source: "description" | "requirements" | "rewardModel";
}

interface SignalPattern {
  key: SignalKey;
  strength: SignalStrength;
  pattern: RegExp;
}

const SIGNAL_PATTERNS: readonly SignalPattern[] = [
  // --- Campaign-supplied assets ---
  {
    key: "provided_assets",
    strength: "explicit",
    pattern:
      /\b(?:use|using|upload|post|publish|share|download)\s+(?:only\s+|all\s+|the\s+|these\s+|our\s+|your\s+)*?(?:provided|supplied|given|attached|approved|campaign'?s?)\s+(?:videos?|assets?|footage|creatives?|content|materials?|images?|clips?|media)\b/i,
  },
  {
    key: "provided_assets",
    strength: "explicit",
    pattern:
      /\b(?:we|the\s+campaign|the\s+brand|us)\s+(?:will\s+|have\s+)?(?:provide|supply|supplying|providing|give|send)s?\s+(?:you\s+(?:with\s+)?|all\s+)?(?:the\s+|our\s+|these\s+)?(?:videos?|assets?|footage|creatives?|content|materials?|images?|clips?|media)\b/i,
  },
  {
    key: "provided_assets",
    strength: "explicit",
    pattern:
      /\b(?:assets?|videos?|footage|creatives?|materials?)\s+(?:are|will\s+be)\s+(?:provided|supplied|given|included|attached)\b/i,
  },
  {
    key: "provided_assets",
    strength: "explicit",
    pattern: /\bdownload\s+(?:and\s+)?(?:upload|post|share|publish)\s+(?:our|the|these|those)\s+(?:videos?|assets?|content|materials?|creatives?)\b/i,
  },
  {
    key: "provided_assets",
    strength: "explicit",
    pattern: /\buse\s+(?:the\s+)?(?:videos?|assets?|footage|creatives?)\s+(?:that\s+)?(?:we|the\s+campaign|the\s+brand)\s+(?:provide|supply|provides|supplies|provided|supplied)\b/i,
  },
  {
    key: "provided_assets",
    strength: "explicit",
    pattern: /\b(?:use|using|with)\s+(?:the\s+|our\s+|their\s+)?(?:brand'?s?\s+)?(?:product\s+|official\s+)?(?:footage|b[- ]roll|video\s+files|raw\s+(?:video|footage)|clips?|video\s+assets?)\b/i,
  },
  {
    key: "provided_assets",
    strength: "explicit",
    pattern: /\bdownload\s+(?:the\s+|these\s+|our\s+|those\s+)?[a-z0-9\s]{0,24}?(?:videos?|assets?|clips?|footage|creatives?|content|materials?)\b/i,
  },

  // --- ONLY supplied assets (nothing else) ---
  {
    key: "provided_only",
    strength: "explicit",
    pattern: /\b(?:use|using|upload|post|publish)\s+only\s+(?:the\s+)?(?:provided|supplied|given|attached|our|the\s+campaign'?s?)\s*(?:videos?|assets?|footage|creatives?|content|materials?|images?|clips?)?\b/i,
  },
  {
    key: "provided_only",
    strength: "explicit",
    pattern: /\b(?:use|using|upload|post|publish)?\s*only\s+(?:use\s+)?(?:the\s+)?(?:videos?|assets?|footage|creatives?|content|materials?|images?|clips?)\s+(?:we|that\s+we|which\s+we|the\s+(?:brand|campaign))\s+(?:provide|provides|provided|supply|supplies|supplied|give|gives|gave|send|sends|sent)\b/i,
  },
  {
    key: "provided_only",
    strength: "explicit",
    pattern: /\bonly\s+(?:use|using|upload|post|publish|share)\s+(?:the\s+)?(?:provided|supplied|given|attached|approved|our|brand|campaign)\s*(?:videos?|assets?|footage|creatives?|content|materials?|images?|clips?)?\b/i,
  },
  {
    key: "provided_only",
    strength: "explicit",
    pattern: /\bonly\s+(?:use|using)\s+(?:the\s+)?(?:provided|supplied|given|attached|our|campaign)\s*(?:videos?|assets?|footage|creatives?|content|materials?)?\b/i,
  },
  {
    key: "provided_only",
    strength: "explicit",
    pattern: /\b(?:no|without)\s+(?:other|additional|new|your\s+own)\s+(?:content|videos?|assets?|material|footage)\b/i,
  },

  // --- Original creator content ---
  {
    key: "original_content",
    strength: "explicit",
    pattern: /\b(?:create|produce|make|record|film|shoot|generate)?\s*(?:an?\s+)?(?:original|your\s+own|your)\s+(?:video|videos|content|post|posts|reel|reels|story|stories|short|shorts|review|tutorial|testimony|testimonial)s?\b/i,
  },
  {
    key: "original_content",
    strength: "explicit",
    pattern: /\b(?:original|user[- ]generated|ugc)\s+(?:content|video|post|creation)\b/i,
  },
  {
    key: "original_content",
    strength: "explicit",
    pattern: /\b(?:film|record)\s+(?:yourself|your\s+own)\b/i,
  },
  {
    key: "original_content",
    strength: "explicit",
    pattern: /\bshow(?:ing)?\s+(?:us\s+)?(?:how\s+you|your)\s+(?:use|apply|style|wear|test|review)\b/i,
  },
  {
    key: "original_content",
    strength: "explicit",
    pattern: /\b(?:share|post|upload)\s+(?:a\s+)?(?:video|reel|story|post)\s+(?:of|showing)\s+(?:you|yourself|your)\b/i,
  },
  {
    key: "original_content",
    strength: "explicit",
    pattern: /\bauthentic(?:ally)?\s+(?:creator|user|your)\s+(?:made|created|produced)?\s*(?:content|review|experience)?\b/i,
  },

  // --- Creator additions ON TOP of supplied material (hybrid signal) ---
  {
    key: "creator_additions",
    strength: "explicit",
    pattern: /\b(?:add|include|insert|record|provide|overlay)\s+your\s+own\s+(?:commentary|narration|voice[- ]?over|voiceover|intro(?:duction)?|outro|reaction|thoughts|review|audio)\b/i,
  },
  {
    key: "creator_additions",
    strength: "explicit",
    pattern: /\b(?:your\s+own|an\s+original|original|a\s+personal)\s+(?:commentary|narration|voice[- ]?over|voiceover|intro(?:duction)?|outro|reaction|thoughts|review|audio|spin|take)\b/i,
  },
  {
    key: "creator_additions",
    strength: "explicit",
    pattern: /\b(?:create|add|include|record|produce)\s+(?:an?\s+)?(?:original\s+)?(?:intro(?:duction)?|outro|commentary|narration|voice[- ]?over|voiceover)\s+(?:to|for|on\s+top\s+of|before|after)\s+(?:the\s+)?(?:supplied|provided|our|the\s+campaign'?s?)?\s*(?:video|videos|footage|assets?|clips?)?\b/i,
  },
  {
    key: "creator_additions",
    strength: "explicit",
    pattern: /\bnarrate\s+(?:the|our|this)\s+(?:footage|video|supplied|provided)\b/i,
  },

  // --- AI content ---
  {
    key: "ai_required",
    strength: "explicit",
    pattern: /\bai[- ]generated\s+(?:content|video|videos|image|images|post|posts|assets?)\s+(?:are\s+|is\s+)?(?:required|mandatory|expected)\b/i,
  },
  {
    key: "ai_required",
    strength: "explicit",
    pattern: /\b(?:generate|create|produce|make|submit)\s+(?:an?\s+)?ai[- ](?:generated\s+)?(?:video|image|content|post|asset|ad|clip|reel|voice[- ]?over|voiceover|narration|audio|script|caption)\b/i,
  },
  {
    key: "ai_required",
    strength: "explicit",
    pattern: /\bai[- ](?:generated\s+)?(?:video|voice[- ]?over|voiceover|narration|audio|image|content)s?\s+(?:required|mandatory|is\s+required|must\s+be\s+(?:used|generated))\b/i,
  },
  {
    key: "ai_required",
    strength: "explicit",
    pattern: /\b(?:required|must)\s+(?:to\s+)?(?:use|be)\s+ai[- ]generated\b/i,
  },
  {
    key: "ai_required",
    strength: "explicit",
    pattern: /\b(?:use|using|with)\s+ai\s+(?:tools?|generation)\s+(?:is\s+)?(?:required|mandatory)\b/i,
  },
  {
    key: "ai_allowed",
    strength: "explicit",
    pattern: /\bai\s+(?:content|tools?|generation|videos?|images?|[- ]assisted?\s+content)\s+(?:are\s+|is\s+)?(?:allowed|permitted|acceptable|accepted|optional|welcome|encouraged)\b/i,
  },
  {
    key: "ai_allowed",
    strength: "explicit",
    pattern: /\b(?:you\s+may|you\s+can|creators\s+may|feel\s+free\s+to)\s+(?:use|use\s+ai|use\s+ai\s+tools?)\b/i,
  },
  {
    key: "ai_allowed",
    strength: "explicit",
    pattern: /\bai[- ]assisted?\s+(?:content|creation)?\s+(?:is\s+)?(?:allowed|permitted|optional)\b/i,
  },
  {
    key: "ai_prohibited",
    strength: "explicit",
    pattern: /\b(?:no|not\s+any)\s+ai[- ](?:generated\s+)?(?:content|videos?|images?|tools?|generation)\b/i,
  },
  {
    key: "ai_prohibited",
    strength: "explicit",
    pattern: /\bai[- ]generated\s+(?:content|videos?|images?)\s+(?:is|are)\s+(?:not\s+|strictly\s+not\s+)?(?:allowed|permitted|accepted)\b/i,
  },
  {
    key: "ai_prohibited",
    strength: "explicit",
    pattern: /\bai\s+(?:content|tools?|generation)\s+(?:is\s+)?(?:forbidden|prohibited|banned|disallowed)\b/i,
  },
  {
    key: "ai_prohibited",
    strength: "explicit",
    pattern: /\b(?:do\s+not|don'?t|must\s+not|cannot|may\s+not)\s+use\s+(?:any\s+)?ai\b/i,
  },
  {
    key: "ai_prohibited",
    strength: "explicit",
    pattern: /\b(?:human[- ]created|manually\s+created|hand[- ]made|authentic\s+human)\s+(?:content\s+)?only\b/i,
  },

  // --- Editing ---
  {
    key: "editing_required",
    strength: "explicit",
    pattern: /\b(?:must\s+|are\s+required\s+to\s+|need\s+to\s+)?(?:edit|remix|customize|cut\s+together|re[- ]edit|combine)\s+(?:the\s+)?(?:provided|supplied|our|the\s+campaign'?s?)\s+(?:footage|assets?|videos?|clips?|material)\b/i,
  },
  {
    key: "editing_required",
    strength: "explicit",
    pattern: /\b(?:editing|remixing|customization)\s+(?:is\s+)?(?:required|mandatory|expected)\b/i,
  },
  {
    key: "editing_allowed",
    strength: "explicit",
    pattern: /\b(?:you\s+may|you\s+can|are\s+allowed\s+to|are\s+permitted\s+to|feel\s+free\s+to)\s+(?:edit|modify|customize|trim|cut|crop|adjust)\b/i,
  },
  {
    key: "editing_allowed",
    strength: "explicit",
    pattern: /\b(?:editing|modifications?|customization)\s+(?:is\s+)?(?:allowed|permitted|optional|welcome)\b/i,
  },
  {
    key: "editing_prohibited",
    strength: "explicit",
    pattern: /\b(?:do\s+not|don'?t|must\s+not|cannot|may\s+not)\s+(?:edit|modify|alter|change|trim|cut|crop)\b/i,
  },
  {
    key: "editing_prohibited",
    strength: "explicit",
    pattern: /\b(?:as[- ]is|unmodified|unedited|without\s+(?:any\s+)?(?:edits?|modification|modifications|changes?|alterations?))\b/i,
  },
  {
    key: "editing_prohibited",
    strength: "explicit",
    pattern: /\bno\s+(?:editing|edits|modifications?|alterations?|changes\s+to\s+the\s+(?:video|asset|footage))\b/i,
  },

  // --- Reposting ---
  {
    key: "repost_required",
    strength: "explicit",
    pattern: /\b(?:repost|reshare|republish|re[- ]upload|retweet|share)\s+(?:our|the|this|these)\s+(?:official\s+)?(?:video|post|content|assets?|announcement|update|reel|image)s?\b/i,
  },
  {
    key: "repost_required",
    strength: "explicit",
    pattern: /\b(?:you\s+must|please|required\s+to)\s+(?:repost|reshare|republish|re[- ]upload|retweet)\b/i,
  },
  {
    key: "repost_permitted",
    strength: "explicit",
    pattern: /\b(?:you\s+may|you\s+can|are\s+allowed\s+to|are\s+permitted\s+to|feel\s+free\s+to)\s+(?:repost|reshare|republish|re[- ]upload|retweet)\b/i,
  },
  {
    key: "repost_permitted",
    strength: "explicit",
    pattern: /\brepost(?:ing|s)?\s+(?:is\s+)?(?:allowed|permitted|optional|welcome)\b/i,
  },

  // --- No content required ---
  {
    key: "no_content",
    strength: "explicit",
    pattern: /\bno\s+(?:content|post|posting|video|creation|creative)\s+(?:required|needed|necessary)\b/i,
  },
  {
    key: "no_content",
    strength: "explicit",
    pattern: /\b(?:just|simply|only)\s+(?:sign\s?up|register|registration|join|follow\s+us|complete\s+the\s+(?:form|survey)|fill\s+(?:out|in)\s+the\s+(?:form|survey))\b/i,
  },
  {
    key: "no_content",
    strength: "explicit",
    pattern: /\b(?:link|banner)\s+(?:placement|in\s+bio|on\s+your\s+(?:page|profile|site))\s+(?:only)?\b/i,
  },
  {
    key: "no_content",
    strength: "explicit",
    pattern: /\b(?:nothing\s+to\s+(?:post|create|make)|no\s+posting\s+(?:necessary|required))\b/i,
  },

  // --- Weak create verbs (never sufficient for AI/original conclusions) ---
  {
    key: "weak_create",
    strength: "weak",
    pattern: /\b(?:create|make|craft|produce)\s+(?:an?\s+)?(?:engaging|creative|fun|exciting|interesting|unique|great)?\s*(?:content|posts?|video|videos|reels?|stories)\b/i,
  },
  {
    key: "weak_create",
    strength: "weak",
    pattern: /\b(?:be\s+creative|creative\s+freedom|post\s+regularly|regular\s+posting)\b/i,
  },
  {
    key: "weak_create",
    strength: "weak",
    pattern: /\buse\s+(?:our\s+)?product\s+creatively\b/i,
  },
];

export interface CampaignText {
  description: string | null;
  requirements: string | null;
  rewardModel: string | null;
}

/** Extract all deterministic content signals from the campaign material. */
export function extractContentSignals(text: CampaignText): ContentSignal[] {
  const fields: Array<{ name: "description" | "requirements" | "rewardModel"; body: string }> = [
    { name: "description", body: text.description ?? "" },
    { name: "requirements", body: text.requirements ?? "" },
    { name: "rewardModel", body: text.rewardModel ?? "" },
  ];
  const signals: ContentSignal[] = [];
  for (const field of fields) {
    if (!field.body.trim()) continue;
    for (const def of SIGNAL_PATTERNS) {
      for (const match of field.body.matchAll(new RegExp(def.pattern.source, "gi"))) {
        const matched = match[0];
        signals.push({
          key: def.key,
          matched,
          snippet: snippetAround(field.body, match.index ?? 0, matched.length),
          strength: def.strength,
          source: field.name,
        });
        break; // one match per pattern per field is enough
      }
    }
  }
  return signals;
}

function snippetAround(text: string, index: number, length: number, width = 90): string {
  const start = Math.max(0, index - Math.floor((width - length) / 2));
  const end = Math.min(text.length, start + width);
  return `…${text.slice(start, end).trim()}…`;
}

export function hasSignal(signals: ContentSignal[], key: SignalKey): ContentSignal | undefined {
  return signals.find((s) => s.key === key);
}

export function hasExplicitSignal(signals: ContentSignal[], key: SignalKey): ContentSignal | undefined {
  return signals.find((s) => s.key === key && s.strength === "explicit");
}
