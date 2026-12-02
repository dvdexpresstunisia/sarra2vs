"use strict";
/* Free-IA-vocales-Apis — logique du tableau de bord */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const state = {
  providers: [],
  filters: { offer: "all", card: null, commercial: null, routable: null },
  q: "",
  sort: "score",
};

/* ---------------- Onglets ---------------- */
$$("#tabs .tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    $$("#tabs .tab").forEach((t) => t.classList.remove("active"));
    $$(".panel").forEach((p) => p.classList.remove("active"));
    tab.classList.add("active");
    $("#panel-" + tab.dataset.tab).classList.add("active");
    if (tab.dataset.tab === "usage") loadUsage();
    if (tab.dataset.tab === "keys") loadKeys();
    if (tab.dataset.tab === "appkey") { loadAppKeys(); loadAkProviders(); }
    if (tab.dataset.tab === "router") loadRouterProviders();
  });
});

/* ---------------- Statistiques ---------------- */
async function loadOverview() {
  const res = await fetch("/api/overview");
  const data = await res.json();
  const s = data.stats;
  const stats = [
    { num: s.providers, lbl: "Fournisseurs" },
    { num: s.freeMinutesPerMonth.toLocaleString("fr-FR") + " min", lbl: "Gratuit / mois" },
    { num: s.modelFamilies, lbl: "Modèles" },
    { num: s.noCard, lbl: "Sans carte" },
    { num: s.commercialYes, lbl: "Usage commercial" },
    { num: s.routableProviders, lbl: "Routables /v1" },
  ];
  $("#stat-cards").innerHTML = stats
    .map((x) => `<div class="stat"><div class="num">${x.num}</div><div class="lbl">${x.lbl}</div></div>`)
    .join("");
}

/* ---------------- Catalogue ---------------- */
function offerBadge(p) {
  const map = {
    monthly: ["b-blue", "🔄 Mensuel"],
    "one-time": ["b-purple", "🎁 Crédit unique"],
    free: ["b-green", "🆓 Illimité"],
  };
  const [cls, label] = map[p.offerType] || ["b-gray", p.offerType];
  return `<span class="badge ${cls}">${label}</span>`;
}
function cardBadge(p) {
  return p.cardRequired
    ? '<span class="badge b-amber">💳 Carte requise</span>'
    : '<span class="badge b-green">💳 Sans carte</span>';
}
function commercialBadge(p) {
  const map = {
    yes: ["b-green", "✅ Commercial"],
    no: ["b-red", "⛔ Non commercial"],
    unknown: ["b-gray", "❓ À vérifier"],
    limited: ["b-amber", "⚠️ Limité"],
  };
  const [cls, label] = map[p.commercialUse] || ["b-gray", p.commercialUse];
  return `<span class="badge ${cls}">${label}</span>`;
}

async function loadProviders() {
  const params = new URLSearchParams({ q: state.q, sort: state.sort, offer: state.filters.offer });
  if (state.filters.card) params.set("card", state.filters.card);
  if (state.filters.commercial) params.set("commercial", state.filters.commercial);
  if (state.filters.routable) params.set("routable", state.filters.routable);
  const res = await fetch("/api/providers?" + params.toString());
  const data = await res.json();
  state.providers = data.providers;
  $("#provider-cards").innerHTML = data.providers.map((p) => `
    <div class="card p-card" data-id="${p.id}">
      <div class="p-head">
        <div>
          <div class="p-name">${p.name}</div>
          <div class="p-tag">${p.tagline}</div>
        </div>
        <div class="score">${p.score}/100</div>
      </div>
      <div class="qty">${p.quantity}</div>
      <div>${offerBadge(p)}${cardBadge(p)}${commercialBadge(p)}
        ${p.keyConfigured ? '<span class="badge b-green">🔑 Clé configurée</span>' : ""}
        ${p.routable ? "" : '<span class="badge b-gray">🧩 Auto-hébergé</span>'}
      </div>
      <div class="p-foot">
        ${p.models.slice(0, 3).map((m) => `<span class="model-tag">${m}</span>`).join("")}
        ${p.models.length > 3 ? `<span class="model-tag">+${p.models.length - 3}</span>` : ""}
        <br>Vérifié le ${new Date(p.verifiedAt).toLocaleDateString("fr-FR")}
      </div>
    </div>`).join("") || '<p class="section-note">Aucun résultat pour ces filtres.</p>';

  $$(".p-card").forEach((el) => el.addEventListener("click", () => openModal(el.dataset.id)));
}

function filtersToParams() { /* géré dans loadProviders */ }

$("#search").addEventListener("input", (e) => { state.q = e.target.value; loadProviders(); });
$("#sort").addEventListener("change", (e) => { state.sort = e.target.value; loadProviders(); });
$$("#filters .chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    const f = chip.dataset.filter;
    const v = chip.dataset.value;
    if (f === "offer") {
      $$('#filters .chip[data-filter="offer"]').forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      state.filters.offer = v;
    } else {
      chip.classList.toggle("active");
      const on = chip.classList.contains("active");
      if (f === "card") state.filters.card = on ? v : null;
      if (f === "commercial") state.filters.commercial = on ? v : null;
      if (f === "routable") state.filters.routable = on ? v : null;
    }
    loadProviders();
  });
});

/* ---------------- Modale détail ---------------- */
async function openModal(id) {
  const res = await fetch("/api/providers/" + id);
  const p = await res.json();
  const f = p.full;
  $("#modal-body").innerHTML = `
    <h3>${f.name}</h3>
    <p class="section-note">${f.tagline}</p>
    <div>${offerBadge(p)}${cardBadge(p)}${commercialBadge(p)}</div>
    <div class="kv">
      <b>Offre gratuite</b><span>${f.offer.label} — <b style="color:var(--accent)">${f.offer.quantity}</b></span>
      <b>Licence</b><span>${f.commercialNote}</span>
      <b>Le piège</b><span>${f.catch}</span>
      <b>Modèles TTS</b><span>${f.models.map((m) => `<span class="model-tag">${m}</span>`).join("")}</span>
      ${f.sttModels.length ? `<b>Modèles STT</b><span>${f.sttModels.map((m) => `<span class="model-tag">${m}</span>`).join("")}</span>` : ""}
      <b>Voix / langues</b><span>${f.voices} · ${f.languages}</span>
      <b>Vérifié le</b><span>${new Date(f.verifiedAt).toLocaleDateString("fr-FR")} (score ${f.score}/100)</span>
      <b>Endpoint</b><span><code>${f.api.routable ? f.api.method + " " + f.api.baseUrl + f.api.ttsPath : "Auto-hébergé — hors routeur"}</code></span>
      <b>Authentification</b><span><code>${f.api.auth.template}</code></span>
      <b>Corps type</b><span><code>${f.api.bodyHint}</code></span>
    </div>
    <div class="btn-row">
      ${f.links.key ? `<a class="btn btn-primary" href="${f.links.key}" target="_blank" rel="noopener">🔑 Obtenir la clé API</a>` : ""}
      ${f.links.docs ? `<a class="btn btn-ghost" href="${f.links.docs}" target="_blank" rel="noopener">📚 Documentation</a>` : ""}
      ${f.links.pricing ? `<a class="btn btn-ghost" href="${f.links.pricing}" target="_blank" rel="noopener">💲 Tarifs</a>` : ""}
    </div>`;
  $("#modal").classList.add("open");
}
$("#modal-close").addEventListener("click", () => $("#modal").classList.remove("open"));
$("#modal").addEventListener("click", (e) => {
  if (e.target.id === "modal") $("#modal").classList.remove("open");
});

/* ---------------- Clés API ---------------- */
async function loadKeys() {
  const [keysRes, provRes] = await Promise.all([
    fetch("/api/keys").then((r) => r.json()),
    fetch("/api/providers?routable=1").then((r) => r.json()),
  ]);
  $("#key-cards").innerHTML = provRes.providers.map((p) => {
    const st = keysRes[p.id];
    return `
    <div class="card key-card">
      <div class="p-head">
        <div>
          <div class="p-name">${p.name}</div>
          <div class="p-tag">${p.quantity}</div>
        </div>
        ${st && st.configured
          ? `<span class="badge b-green">🔑 ${st.masked}</span>`
          : '<span class="badge b-gray">Aucune clé</span>'}
      </div>
      <div class="key-line">
        <input type="password" id="key-input-${p.id}" placeholder="Collez votre clé API…">
        ${st && st.configured
          ? `<button class="btn btn-danger" data-del="${p.id}">Supprimer</button>`
          : ""}
        <button class="btn btn-green" data-save="${p.id}">Enregistrer</button>
      </div>
      <div class="key-status">
        <a href="${p.keyUrl}" target="_blank" rel="noopener">Obtenir une clé →</a>
      </div>
    </div>`;
  }).join("");

  $$("[data-save]").forEach((btn) => btn.addEventListener("click", async () => {
    const id = btn.dataset.save;
    const key = $("#key-input-" + id).value.trim();
    if (!key) return alert("Collez d'abord une clé API.");
    await fetch("/api/keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, key }),
    });
    loadKeys();
    loadProviders();
  }));
  $$("[data-del]").forEach((btn) => btn.addEventListener("click", async () => {
    await fetch("/api/keys/" + btn.dataset.del, { method: "DELETE" });
    loadKeys();
    loadProviders();
  }));
}

/* ---------------- Utilisation ---------------- */
async function loadUsage() {
  const res = await fetch("/api/usage");
  const data = await res.json();
  $("#usage-month").textContent = data.month;
  $("#usage-rows").innerHTML = data.rows.map((r) => `
    <tr>
      <td><b>${r.name}</b></td>
      <td>${r.freeCharacters < 0 ? "∞ illimité" : r.freeCharacters.toLocaleString("fr-FR") + " car."}</td>
      <td>${r.usedCharacters.toLocaleString("fr-FR")} car. <span style="color:var(--muted)">(${r.usedMinutes} min)</span></td>
      <td>${r.remainingCharacters < 0 ? "∞" : r.remainingCharacters.toLocaleString("fr-FR") + " car."}</td>
      <td>${r.requests}</td>
      <td><div class="bar-wrap"><div class="bar" style="width:${r.pct}%"></div></div></td>
    </tr>`).join("");
}
$("#btn-reset-usage").addEventListener("click", async () => {
  await fetch("/api/usage/reset", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  loadUsage();
});

/* ---------------- Routeur ---------------- */
let routerProvidersCache = [];
function updateRouterModels() {
  const providerId = $("#rt-provider").value;
  const modelSel = $("#rt-model");
  if (!modelSel) return;
  const current = modelSel.value;
  let models = [];
  if (providerId) {
    const p = routerProvidersCache.find((x) => x.id === providerId);
    if (p && Array.isArray(p.models)) {
      models = p.models.map((m) => ({ value: m, label: m }));
    }
  } else {
    for (const p of routerProvidersCache) {
      for (const m of (p.models || [])) {
        models.push({ value: `${p.id}/${m}`, label: `${p.name} — ${m}` });
      }
    }
  }
  modelSel.innerHTML = '<option value="">Auto (par défaut)</option>' +
    models.map((m) => `<option value="${m.value}">${m.label}</option>`).join("");
  if (current && models.some((m) => m.value === current)) modelSel.value = current;
}

async function loadRouterProviders() {
  const res = await fetch("/api/providers");
  const data = await res.json();
  routerProvidersCache = data.providers || [];
  const sel = $("#rt-provider");
  const current = sel.value;
  sel.innerHTML = '<option value="">Auto (recommandé)</option>' +
    routerProvidersCache.map((p) => `<option value="${p.id}">${p.name}</option>`).join("");
  sel.value = current;
  updateRouterModels();
}
$("#rt-provider")?.addEventListener("change", updateRouterModels);

function showResult(obj) {
  const el = $("#rt-result");
  el.style.display = "block";
  el.textContent = typeof obj === "string" ? obj : JSON.stringify(obj, null, 2);
}

$("#btn-simulate").addEventListener("click", async () => {
  showResult("Simulation en cours…");
  const res = await fetch("/api/simulate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      input: $("#rt-text").value,
      provider: $("#rt-provider").value || undefined,
    }),
  });
  showResult(await res.json());
});

$("#btn-synth").addEventListener("click", async () => {
  showResult("Synthèse en cours… le routeur tente les fournisseurs dans l'ordre.");
  const res = await fetch("/api/synthesize", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      input: $("#rt-text").value,
      model: $("#rt-model")?.value || undefined,
      provider: $("#rt-provider").value || undefined,
    }),
  });
  const headers = {
    mode: res.headers.get("X-Router-Mode"),
    provider: res.headers.get("X-Provider-Used"),
    model: res.headers.get("X-Model-Used"),
    characters: res.headers.get("X-Characters-Billed"),
    quotaRemaining: res.headers.get("X-Quota-Remaining"),
    failovers: res.headers.get("X-Failover-Count"),
    failedAttempts: res.headers.get("X-Failed-Attempts"),
    failoverErrors: res.headers.get("X-Failover-Errors") ? decodeURIComponent(res.headers.get("X-Failover-Errors")) : null,
    contentType: res.headers.get("Content-Type"),
  };
  if (res.ok && (headers.contentType || "").startsWith("audio/")) {
    const blob = await res.blob();
    const audio = $("#rt-audio");
    audio.src = URL.createObjectURL(blob);
    audio.style.display = "block";
    const isDemoFallback = headers.mode === "demo-fallback";
    const isDemo = headers.mode === "demo";
    showResult({
      statut: isDemoFallback ? "⚠️ Échec fournisseur (repli démo)" : (isDemo ? "ℹ️ Mode démo" : "✅ Audio généré"),
      ...headers,
      note: isDemoFallback
        ? "Le fournisseur a renvoyé une erreur (voir failoverErrors ci-dessus). Le son joué est un bip de démonstration."
        : (isDemo
          ? "Mode démonstration : aucune clé configurée, aucun quota consommé."
          : "Synthèse réelle — le quota du fournisseur a été débité.")
    });
  } else {
    showResult({ statut: "❌ Échec", ...headers, detail: await res.json().catch(() => ({})) });
    $("#rt-audio").style.display = "none";
  }
});

/* ---------------- Clé API unifiée ---------------- */
let akSelection = new Set();

async function loadAkProviders() {
  const res = await fetch("/api/providers?routable=1");
  const data = await res.json();
  akSelection = new Set(data.providers.map((p) => p.id));
  const el = $("#ak-providers");
  el.innerHTML =
    '<button class="chip active" data-ak="all">✅ Toutes</button>' +
    data.providers.map((p) => `<button class="chip active" data-ak-id="${p.id}">${p.name}</button>`).join("");
  const syncAll = () => {
    const allBtn = el.querySelector('[data-ak="all"]');
    allBtn.classList.toggle("active", akSelection.size === data.providers.length);
  };
  el.querySelector('[data-ak="all"]').addEventListener("click", () => {
    akSelection = new Set(data.providers.map((p) => p.id));
    el.querySelectorAll("[data-ak-id]").forEach((c) => c.classList.add("active"));
    syncAll();
  });
  el.querySelectorAll("[data-ak-id]").forEach((chip) => {
    chip.addEventListener("click", () => {
      const id = chip.dataset.akId;
      if (akSelection.has(id)) { akSelection.delete(id); chip.classList.remove("active"); }
      else { akSelection.add(id); chip.classList.add("active"); }
      syncAll();
    });
  });
}

async function loadAppKeys() {
  const res = await fetch("/api/appkeys");
  const data = await res.json();
  const container = $("#appkey-list");
  if (!data.keys.length) {
    container.innerHTML = '<p class="section-note">Aucune clé unifiée pour le moment — créez-en une ci-dessus pour utiliser l\'API depuis votre application.</p>';
    return;
  }
  container.innerHTML = data.keys.map((k) => `
    <div class="card">
      <div class="p-head">
        <div>
          <div class="p-name">🔐 ${k.name}</div>
          <div class="p-tag"><code>${k.masked}</code></div>
        </div>
        <div class="score">${k.requests} req.</div>
      </div>
      <div class="p-foot">
        Créée le ${new Date(k.createdAt).toLocaleDateString("fr-FR")} ·
        dernier usage : ${k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleString("fr-FR") : "jamais"}
      </div>
      <div class="btn-row">
        <button class="btn btn-ghost" data-reveal="${k.id}">👁 Révéler</button>
        <button class="btn btn-ghost" data-copyapp="${k.id}">📋 Copier</button>
        <button class="btn btn-danger" data-delapp="${k.id}">🗑 Révoquer</button>
      </div>
      <div data-attached="${k.id}" style="margin-top:12px"><p class="section-note">Chargement des IA attachées…</p></div>
    </div>`).join("");

  for (const k of data.keys) {
    const att = await fetch(`/api/appkeys/${k.id}/attached`).then((r) => r.json());
    const box = document.querySelector(`[data-attached="${k.id}"]`);
    if (!box) continue;
    box.innerHTML =
      `<div class="p-tag" style="margin-bottom:6px"><b>${att.attachedCount} IA vocale(s) attachée(s)</b> — routées par <code>/v1/audio/speech</code></div>` +
      att.attached.map((p) => `
        <div class="p-foot" style="display:flex;justify-content:space-between;align-items:center;gap:8px;border-top:1px solid var(--border);padding:7px 0">
          <span><b>${p.name}</b> ${p.models.slice(0, 2).map((m) => `<span class="model-tag">${m}</span>`).join("")}</span>
          <span>${p.keyConfigured
            ? '<span class="badge b-green">clé configurée</span>'
            : '<span class="badge b-amber">clé fournisseur manquante</span>'}</span>
        </div>`).join("");
  }

  $$("[data-reveal]").forEach((btn) => btn.addEventListener("click", async () => {
    const d = await fetch(`/api/appkeys/${btn.dataset.reveal}/reveal`).then((r) => r.json());
    const codeEl = btn.closest(".card").querySelector(".p-tag code");
    if (codeEl && d.key) codeEl.textContent = d.key;
  }));
  $$("[data-copyapp]").forEach((btn) => btn.addEventListener("click", async () => {
    const d = await fetch(`/api/appkeys/${btn.dataset.copyapp}/reveal`).then((r) => r.json());
    if (d.key && navigator.clipboard) {
      await navigator.clipboard.writeText(d.key);
      btn.textContent = "✅ Copiée";
      setTimeout(() => (btn.textContent = "📋 Copier"), 1500);
    }
  }));
  $$("[data-delapp]").forEach((btn) => btn.addEventListener("click", async () => {
    if (!confirm("Révoquer cette clé unifiée ? Les applications qui l'utilisent recevront un 401.")) return;
    await fetch("/api/appkeys/" + btn.dataset.delapp, { method: "DELETE" });
    loadAppKeys();
  }));
}

$("#btn-create-appkey").addEventListener("click", async () => {
  const name = $("#ak-name").value.trim() || "Mon application";
  const providers = akSelection.size ? Array.from(akSelection) : "all";
  const res = await fetch("/api/appkeys", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, providers }),
  });
  const created = await res.json();
  if (!created.key) return showResult(created);
  $("#ak-created").style.display = "block";
  $("#ak-created-key").textContent = created.key;
  $("#ak-created-curl").textContent =
    "# Utilisez cette clé dans votre application :\n" +
    `curl http://localhost:3000/v1/providers \\\n  -H "Authorization: Bearer ${created.key}"`;
  $("#btn-copy-appkey").onclick = async () => {
    if (navigator.clipboard) await navigator.clipboard.writeText(created.key);
    $("#btn-copy-appkey").textContent = "✅ Copiée";
    setTimeout(() => ($("#btn-copy-appkey").textContent = "📋 Copier la clé"), 1500);
  };
  loadAppKeys();
});

/* ---------------- Init ---------------- */
loadOverview();
loadProviders();
loadRouterProviders();
