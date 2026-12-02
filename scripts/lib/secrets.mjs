// Détection de secrets et de fichiers qui ne doivent jamais entrer dans git.
// Aucune dépendance : fonctionne avec Node seul. Les valeurs trouvées ne sont
// jamais affichées en entier (4 premiers caractères + longueur).

export const IGNORE_MARKER = 'secret-scan:ignore';
export const DEFAULT_MAX_FILE_MB = 50;
export const MAX_SCAN_BYTES = 8 * 1024 * 1024;

// Valeurs d'exemple : acceptées pour la règle générique « clé = "valeur" » seulement.
const PLACEHOLDER = /(fake|test|exemple|example|dummy|placeholder|changeme|xxxx|0123456789|votre|your|\.\.\.)/i;

export const RULES = [
  { id: 'google', label: 'clé API Google (AIza…)', re: /AIza[0-9A-Za-z_-]{35}/g },
  { id: 'sk', label: 'clé de type sk-… (OpenAI, Anthropic…)', re: /\bsk-[A-Za-z0-9_-]{20,}/g },
  { id: 'sk_hex', label: 'clé de type sk_… (ElevenLabs)', re: /\bsk_[0-9a-f]{32,}\b/g },
  { id: 'gsk', label: 'clé Groq (gsk_…)', re: /\bgsk_[A-Za-z0-9]{20,}/g },
  { id: 'github', label: 'jeton GitHub', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/g },
  { id: 'slack', label: 'jeton Slack', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { id: 'aws', label: 'clé d\'accès AWS', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { id: 'private-key', label: 'clé privée', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g },
  { id: 'enc-blob', label: 'secret chiffré de state.json (enc:v1:…)', re: /enc:v1:[A-Za-z0-9+/=_-]{40,}/g },
  {
    id: 'assignment',
    label: 'secret écrit en dur (clé = "valeur")',
    re: /(?:api[_-]?key|apikey|secret|token|password|passwd|mot_?de_?passe)["']?\s*[:=]\s*["']([A-Za-z0-9_\-/+=.]{24,})["']/gi,
    placeholderOk: true,
  },
];

function mask(value) {
  const v = String(value);
  return `${v.slice(0, 4)}…(${v.length} car.)`;
}

/** Cherche des secrets dans un texte. Renvoie [{ line, rule, label, preview }]. */
export function scanText(text) {
  const findings = [];
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length < 20 || line.includes(IGNORE_MARKER)) continue;
    for (const rule of RULES) {
      rule.re.lastIndex = 0;
      for (const m of line.matchAll(rule.re)) {
        const value = m[1] ?? m[0];
        if (rule.placeholderOk && PLACEHOLDER.test(value)) continue;
        findings.push({ line: i + 1, rule: rule.id, label: rule.label, preview: mask(value) });
      }
    }
  }
  return findings;
}

/** Fichiers qui ne doivent jamais être suivis par git. Renvoie la raison, ou null. */
export function forbiddenReason(relPath) {
  const p = String(relPath).replace(/\\/g, '/');
  const base = p.split('/').pop().toLowerCase();
  if (/^state\.json(\..*)?$/.test(base)) return "état local de l'application (contient les clés API)";
  if (base === '.env' || (base.startsWith('.env.') && !/\.(example|sample|template)$/.test(base))) {
    return "fichier d'environnement (clés)";
  }
  if (base === 'keys.json') return 'fichier de clés';
  if (/\.(pem|key|pfx|p12)$/.test(base) || /^id_(rsa|ed25519|ecdsa)$/.test(base)) return 'clé privée / certificat';
  if (base.endsWith('.log')) return 'journal (peut contenir des secrets)';
  if (p.split('/').includes('userData')) return 'données utilisateur (userData)';
  return null;
}

/**
 * Analyse une liste de fichiers.
 *  read(rel)  -> Buffer | null   contenu à analyser
 *  size(rel)  -> number | null   taille en octets
 * Renvoie [{ file, kind: 'interdit'|'taille'|'secret', detail, line? }].
 */
export function scanFiles(files, { read, size, maxFileMb = DEFAULT_MAX_FILE_MB, checkForbidden = true }) {
  const out = [];
  const maxBytes = maxFileMb * 1024 * 1024;
  for (const file of files) {
    if (checkForbidden) {
      const why = forbiddenReason(file);
      if (why) {
        out.push({ file, kind: 'interdit', detail: why });
        continue;
      }
    }
    const bytes = size(file);
    if (bytes != null && bytes > maxBytes) {
      out.push({ file, kind: 'taille', detail: `${(bytes / 1048576).toFixed(1)} Mo (limite ${maxFileMb} Mo, SARRA_MAX_FILE_MB)` });
      continue;
    }
    if (bytes != null && bytes > MAX_SCAN_BYTES) continue;
    const buf = read(file);
    if (!buf || buf.includes(0)) continue; // absent ou binaire
    for (const f of scanText(buf.toString('utf8'))) {
      out.push({ file, kind: 'secret', detail: `${f.label} : ${f.preview}`, line: f.line });
    }
  }
  return out;
}

export function formatFindings(findings) {
  const lines = findings.map((f) => {
    const where = f.line ? `${f.file}:${f.line}` : f.file;
    const tag = f.kind === 'interdit' ? 'FICHIER INTERDIT' : f.kind === 'taille' ? 'TROP GROS' : 'SECRET';
    return `  [${tag}] ${where} — ${f.detail}`;
  });
  if (findings.some((f) => f.kind === 'secret')) {
    lines.push(`  Faux positif ? Ajoute « ${IGNORE_MARKER} » en commentaire sur la même ligne.`);
  }
  return lines.join('\n');
}
