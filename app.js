"use strict";
// Appli « Espèces » : saisie hors ligne des dépenses, changes et ventes en espèces.
// Les données restent dans le navigateur du téléphone ; l'export ZIP se dépose dans l'onglet Import > Espèces du PC.

const $ = s => document.querySelector(s);
const esc = t => String(t ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const SUIVIES = ["EUR", "MAD"];
const DEVISES_DEFAUT = ["EUR", "MAD", "ALL", "SAR"];
const JOURS_RAPPEL = 30;

// ---------- stockage ----------
const lire = (cle, defaut) => { try { return JSON.parse(localStorage.getItem(cle)) ?? defaut; } catch { return defaut; } };
const ecrire = (cle, v) => { try { localStorage.setItem(cle, JSON.stringify(v)); } catch { /* quota */ } };
let reglages = lire("esp_reglages", { devise: "EUR", derniere_export: null, recentes: [] });
let catalogue = lire("esp_catalogue", null);

let bd;
function ouvrirBD() {
  return new Promise((ok, ko) => {
    const r = indexedDB.open("especes", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("saisies", { keyPath: "uid" });
    r.onsuccess = () => { bd = r.result; ok(); };
    r.onerror = () => ko(r.error);
  });
}
const tx = (mode) => bd.transaction("saisies", mode).objectStore("saisies");
const req = r => new Promise((ok, ko) => { r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error); });
const toutes = () => req(tx("readonly").getAll());
const enregistrer = s => req(tx("readwrite").put(s));
const supprimer = uid => req(tx("readwrite").delete(uid));

// ---------- utilitaires ----------
const aujourdhui = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : "u" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10));
const nombre = v => { const n = parseFloat(String(v).replace(/\s/g, "").replace(",", ".")); return Number.isFinite(n) ? n : null; };
const fmt = n => new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 }).format(n);
const devises = () => (catalogue && catalogue.devises && catalogue.devises.length ? catalogue.devises : DEVISES_DEFAUT);
function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.add("visible"); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("visible"), 2200); }

// ---------- état de l'écran ----------
let typeCourant = "depense";
let edition = null;          // saisie en cours de modification
let photo = null;            // Blob JPEG réduit
let dernierZip = null;       // {blob, uids, nom}

// ---------- pays / devise ----------
function remplirPays() {
  const opts = [["EUR", "Europe · EUR"], ["MAD", "Maroc · MAD"]];
  for (const d of devises()) if (!SUIVIES.includes(d)) opts.push([d, "Autre · " + d]);
  $("#pays").innerHTML = opts.map(([v, l]) => `<option value="${v}" ${v === reglages.devise ? "selected" : ""}>${esc(l)}</option>`).join("");
}
$("#pays").addEventListener("change", e => { reglages.devise = e.target.value; ecrire("esp_reglages", reglages); dessinerForm(); });

// ---------- formulaire ----------
function voyagePour(date) {
  if (!catalogue || !catalogue.voyages) return null;
  return catalogue.voyages.find(v => v.debut && v.debut <= date && date <= (v.fin || "9999-12-31")) || null;
}
const optionsDevise = (sel) => devises().map(d => `<option ${d === sel ? "selected" : ""}>${esc(d)}</option>`).join("");

function selectCategories(cat, sous) {
  if (!catalogue || !catalogue.categories || !catalogue.categories.length)
    return `<p class="petit">Pas de catalogue chargé (onglet Export) : saisie libre.</p>
      <label class="champ">Catégorie<input id="cat" value="${esc(cat || "")}"></label>
      <label class="champ">Sous-catégorie<input id="sous" value="${esc(sous || "")}"></label>`;
  const rec = (reglages.recentes || []).slice(0, 5);
  const chips = rec.length ? `<div class="petit">Récentes</div><div class="actions" style="flex-wrap:wrap">` +
    rec.map((r, i) => `<button type="button" data-rec="${i}" style="flex:none">${esc(r[0])} › ${esc(r[1])}</button>`).join("") + "</div>" : "";
  return `${chips}
    <div class="ligne2">
      <label class="champ">Catégorie<select id="cat">${catalogue.categories.map(c => `<option ${c.nom === cat ? "selected" : ""}>${esc(c.nom)}</option>`).join("")}</select></label>
      <label class="champ">Sous-catégorie<select id="sous"></select></label>
    </div>`;
}
function remplirSous(cat, sous) {
  const el = $("#sous"); if (!el || el.tagName !== "SELECT") return;
  const c = catalogue.categories.find(x => x.nom === (cat || $("#cat").value)) || catalogue.categories[0];
  el.innerHTML = c.sous_categories.map(s => `<option ${s === sous ? "selected" : ""}>${esc(s)}</option>`).join("");
}

// Tout ce qui peut être choisi pour un crédit : crédits connus (actifs d'abord), personnes / organismes connus de l'outil,
// et noms ajoutés ici depuis le dernier catalogue.
function interlocuteurs() {
  const prets = ((catalogue && catalogue.credits) || []).map(p => ({ cle: "L:" + p.id, nom: p.nom, devise: p.devise, type: p.type, actif: p.actif !== false }));
  const vus = new Set(prets.map(p => p.nom.toLowerCase()));
  const autres = [];
  for (const p of [...((catalogue && catalogue.personnes) || []), ...(reglages.nouveaux || [])]) {
    if (vus.has(p.nom.toLowerCase())) continue; vus.add(p.nom.toLowerCase());
    autres.push({ cle: "N:" + p.nom, nom: p.nom, devise: null, type: p.type || "p", actif: true });
  }
  return [...prets, ...autres.sort((a, b) => a.nom.localeCompare(b.nom, "fr"))];
}

function dessinerForm() {
  const e = edition || {};
  const t = typeCourant, f = $("#form"), dev = e.devise || reglages.devise, date = e.date || aujourdhui();
  document.querySelectorAll("#types button").forEach(b => b.classList.toggle("actif", b.dataset.type === t));
  let h = "";
  if (t === "credit") {
    const liste = interlocuteurs();
    let sel = e.credit_id ? "L:" + e.credit_id : (e.credit_nom ? "N:" + e.credit_nom : (liste[0] ? liste[0].cle : ""));
    if (!liste.some(p => p.cle === sel)) sel = "";
    h += `<div class="ligne2"><label class="champ">Sens<select id="sens">
            <option value="recu" ${e.sens !== "paye" ? "selected" : ""}>J'ai reçu des espèces</option>
            <option value="paye" ${e.sens === "paye" ? "selected" : ""}>J'ai remboursé en espèces</option></select></label>
          <label class="champ">Personne / organisme<select id="credit">${liste.map(p => `<option value="${esc(p.cle)}" ${p.cle === sel ? "selected" : ""}>${esc(p.nom)}${p.devise ? " (" + esc(p.devise) + ")" : ""}${p.actif ? "" : " · clos"}</option>`).join("")}
            <option value="" ${!sel ? "selected" : ""}>➕ Nouveau…</option></select></label></div>
          <div id="blocNom"></div>
          <div class="ligne"><label class="champ">Montant<input id="montant" inputmode="decimal" value="${esc(e.montant ?? "")}"></label>
          <label class="champ">Devise<select id="devise">${SUIVIES.map(d => `<option ${d === (SUIVIES.includes(dev) ? dev : "EUR") ? "selected" : ""}>${d}</option>`).join("")}</select></label></div>
          <div id="blocConv"></div>
          <label class="champ">Note (facultatif)<input id="libelle" value="${esc(e.libelle || "")}" placeholder="Prêt, remboursement partiel…"></label>`;
  } else if (t === "change") {
    h += `<div class="ligne"><label class="champ">Montant donné<input id="montant" inputmode="decimal" value="${esc(e.montant ?? "")}"></label>
          <label class="champ">Devise<select id="devise">${optionsDevise(dev)}</select></label></div>
          <div class="ligne"><label class="champ">Montant reçu<input id="recu" inputmode="decimal" value="${esc(e.montant_recu ?? "")}"></label>
          <label class="champ">Devise<select id="devise_recue">${optionsDevise(e.devise_recue || (dev === "EUR" ? "MAD" : "EUR"))}</select></label></div>
          <p class="petit" id="taux"></p>`;
  } else {
    h += `<div class="ligne"><label class="champ">Montant<input id="montant" inputmode="decimal" autofocus value="${esc(e.montant ?? "")}"></label>
          <label class="champ">Devise<select id="devise">${optionsDevise(dev)}</select></label></div>`;
    if (t === "depense") h += selectCategories(e.categorie, e.sous_categorie);
    h += `<label class="champ">Libellé (obligatoire)<input id="libelle" value="${esc(e.libelle || "")}" placeholder="${t === "vente" ? "Vélo, Leboncoin" : "Marché, mécanicien…"}"></label>
          <div id="blocEur"></div>`;
  }
  h += `<label class="champ">Date<input id="date" type="date" value="${date}"></label>`;
  if (t === "depense") {
    h += `<div id="blocVoyage"></div>
          <label class="champ">📷 Photo du reçu (facultatif)<input id="photo" type="file" accept="image/*" capture="environment"></label>
          <div class="petit" id="photoEtat">${e.photo ? "Photo déjà jointe (en choisir une autre la remplace)." : ""}</div>`;
  }
  h += `<button class="gros" type="submit">${edition ? "💾 Enregistrer les changements" : "Enregistrer"}</button>`;
  if (edition) h += `<button type="button" class="gros secondaire" id="annuler">Annuler</button>`;
  f.innerHTML = h;
  photo = e.photo || null;
  if (t === "depense") remplirSous(e.categorie, e.sous_categorie);
  majDevise(); majVoyage(); if (t === "credit") { majCredit(); $("#credit").addEventListener("change", majCredit); $("#devise").addEventListener("change", majCredit); }
  f.querySelectorAll("[data-rec]").forEach(b => b.addEventListener("click", () => {
    const r = reglages.recentes[+b.dataset.rec]; $("#cat").value = r[0]; remplirSous(r[0], r[1]);
  }));
  if ($("#cat") && $("#cat").tagName === "SELECT") $("#cat").addEventListener("change", () => remplirSous($("#cat").value));
  $("#devise").addEventListener("change", majDevise);
  $("#date").addEventListener("change", majVoyage);
  if ($("#devise_recue")) { ["#montant", "#recu", "#devise", "#devise_recue"].forEach(s => $(s).addEventListener("input", majTaux)); majTaux(); }
  if ($("#photo")) $("#photo").addEventListener("change", chargerPhoto);
  if ($("#annuler")) $("#annuler").addEventListener("click", () => { edition = null; dessinerForm(); });
}
function creditChoisi() {
  const v = $("#credit").value; return v ? (interlocuteurs().find(p => p.cle === v) || null) : null;
}
function majCredit() {
  const e = edition || {}, c = creditChoisi(), nom = $("#blocNom"), conv = $("#blocConv");
  nom.innerHTML = c ? "" : `<label class="champ">Nom de la personne ou de l'organisme<input id="credit_nom" value="${esc(e.credit_nom || "")}"></label>
    <label class="case"><input type="checkbox" id="credit_org" ${e.credit_type === "m" ? "checked" : ""}> 🏢 C'est un organisme (société, banque, administration…)</label>
    <p class="petit">Il sera créé dans l'outil à l'import.</p>`;
  conv.innerHTML = c && c.devise && c.devise !== $("#devise").value
    ? `<label class="champ">Montant en ${esc(c.devise)} (devise du crédit ; sinon demandé sur le PC)<input id="conv" inputmode="decimal" value="${esc(e.montant_recu ?? "")}"></label>` : "";
}
function majDevise() {
  const b = $("#blocEur"); if (!b) return;
  const dev = $("#devise").value, e = edition || {};
  b.innerHTML = SUIVIES.includes(dev) ? "" :
    `<label class="champ">Équivalent en EUR (facultatif, demandé sur le PC sinon)<input id="eur" inputmode="decimal" value="${esc(e.montant_eur ?? "")}"></label>`;
}
function majVoyage() {
  const b = $("#blocVoyage"); if (!b) return;
  const v = voyagePour($("#date").value), e = edition || {};
  b.innerHTML = v ? `<label class="case"><input type="checkbox" id="voyage" data-id="${v.id}" ${(!edition || e.voyage_id) ? "checked" : ""}> ✈️ Rattacher au voyage « ${esc(v.nom)} »</label>` : "";
}
function majTaux() {
  const m = nombre($("#montant").value), r = nombre($("#recu").value);
  $("#taux").textContent = m && r ? `Taux : 1 ${$("#devise").value} = ${fmt(r / m)} ${$("#devise_recue").value}` : "";
}
async function chargerPhoto(ev) {
  const fichier = ev.target.files[0]; if (!fichier) return;
  $("#photoEtat").textContent = "Réduction de la photo…";
  try {
    const bmp = await createImageBitmap(fichier);
    const k = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas"); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    photo = await new Promise(ok => c.toBlob(ok, "image/jpeg", 0.7));
    $("#photoEtat").textContent = `📷 Photo prête (${Math.round(photo.size / 1024)} Ko)`;
  } catch { photo = fichier; $("#photoEtat").textContent = "📷 Photo jointe (non réduite)."; }
}

$("#form").addEventListener("submit", async ev => {
  ev.preventDefault();
  const t = typeCourant, montant = nombre($("#montant").value), date = $("#date").value;
  if (!montant || montant <= 0) return toast("Montant à saisir");
  if (!date) return toast("Date à saisir");
  const s = { uid: edition ? edition.uid : uuid(), type: t, date, montant, devise: $("#devise").value, categorie: null, sous_categorie: null,
    libelle: null, voyage_id: null, montant_eur: null, montant_recu: null, devise_recue: null, photo: null, credit_id: null, credit_nom: null, credit_type: null, sens: null, envoye: false, cree: edition ? edition.cree : new Date().toISOString() };
  if (t === "credit") {
    const c = creditChoisi();
    s.sens = $("#sens").value; s.libelle = $("#libelle").value.trim() || null;
    if (c && c.cle.startsWith("L:")) { s.credit_id = +c.cle.slice(2); if ($("#conv")) { s.montant_recu = nombre($("#conv").value); s.devise_recue = c.devise; } }
    else if (c) { s.credit_nom = c.nom; s.credit_type = c.type; }
    else {
      s.credit_nom = $("#credit_nom").value.trim().replace(/\s+/g, " "); if (!s.credit_nom) return toast("Nom à saisir");
      s.credit_type = $("#credit_org").checked ? "m" : "p";
    }
    if (s.credit_nom) {      // le nom reste proposé sur le téléphone jusqu'au prochain catalogue
      reglages.nouveaux = [...(reglages.nouveaux || []).filter(p => p.nom.toLowerCase() !== s.credit_nom.toLowerCase()), { nom: s.credit_nom, type: s.credit_type }];
      ecrire("esp_reglages", reglages);
    }
  } else if (t === "change") {
    s.montant_recu = nombre($("#recu").value); s.devise_recue = $("#devise_recue").value;
    if (!s.montant_recu || s.montant_recu <= 0) return toast("Montant reçu à saisir");
    if (s.devise === s.devise_recue) return toast("Les deux devises sont identiques");
  } else {
    s.libelle = $("#libelle").value.trim(); if (!s.libelle) return toast("Le libellé est obligatoire");
    if ($("#eur")) s.montant_eur = nombre($("#eur").value);
  }
  if (t === "depense") {
    s.categorie = ($("#cat").value || "").trim(); s.sous_categorie = ($("#sous").value || "").trim();
    if (!s.categorie || !s.sous_categorie) return toast("Catégorie à choisir");
    if ($("#voyage") && $("#voyage").checked) s.voyage_id = +$("#voyage").dataset.id;
    s.photo = photo;
    reglages.recentes = [[s.categorie, s.sous_categorie], ...(reglages.recentes || []).filter(r => !(r[0] === s.categorie && r[1] === s.sous_categorie))].slice(0, 8);
    ecrire("esp_reglages", reglages);
  }
  await enregistrer(s);
  const etait = !!edition; edition = null;
  toast(etait ? "Modifié ✓" : "Enregistré ✓");
  dessinerForm(); majRappel(); majSoldes(false);
});
$("#types").addEventListener("click", e => { const b = e.target.closest("button"); if (b) { typeCourant = b.dataset.type; edition = null; dessinerForm(); } });

// ---------- solde des espèces en poche (information, pas une transaction) ----------
// Dernier solde saisi + effet des saisies faites depuis (créées après lui et datées à partir de sa date).
function effet(s, devise) {
  switch (s.type) {
    case "depense": return s.devise === devise ? -s.montant : 0;
    case "vente": return s.devise === devise ? s.montant : 0;
    case "credit": return s.devise === devise ? (s.sens === "recu" ? s.montant : -s.montant) : 0;
    case "change": return (s.devise === devise ? -s.montant : 0) + (s.devise_recue === devise ? s.montant_recu : 0);
    default: return 0;
  }
}
const dernierSolde = (lst, devise) => lst.filter(s => s.type === "solde" && s.devise === devise).sort((a, b) => b.cree.localeCompare(a.cree))[0] || null;
function soldeCourant(lst, devise) {
  const ref = dernierSolde(lst, devise); if (!ref) return null;
  return ref.montant + lst.filter(s => s.type !== "solde" && s.cree > ref.cree && s.date >= ref.date).reduce((t, s) => t + effet(s, devise), 0);
}
async function majSoldes(ouvert) {
  const lst = await toutes(), el = $("#soldes");
  const jour = d => d ? d.date.slice(8, 10) + "/" + d.date.slice(5, 7) : "";
  const cases = SUIVIES.map(d => {
    const v = soldeCourant(lst, d), ref = dernierSolde(lst, d);
    return `<div><div class="petit">${d}</div><div class="gros-chiffre">${v === null ? "—" : fmt(v)}</div><div class="petit">${ref ? "compté le " + jour(ref) : "à renseigner"}</div></div>`;
  }).join("");
  el.innerHTML = `<div class="rangee"><h3>💶 Espèces en poche</h3><button type="button" class="petit-bouton" id="majSolde">✏️ Mettre à jour</button></div>
    <div class="deux">${cases}</div>
    <div id="formSolde" ${ouvert ? "" : "hidden"}>
      <p class="petit">Compte ce que tu as vraiment. Ce n'est pas une transaction : c'est une information, ensuite tes saisies la mettent à jour.</p>
      <div class="ligne2"><label class="champ">Solde EUR<input id="soldeEUR" inputmode="decimal" placeholder="inchangé"></label>
      <label class="champ">Solde MAD<input id="soldeMAD" inputmode="decimal" placeholder="inchangé"></label></div>
      <label class="champ">Date du comptage<input id="soldeDate" type="date" value="${aujourdhui()}"></label>
      <button type="button" class="gros" id="enregSolde">Enregistrer le solde</button></div>`;
  $("#majSolde").addEventListener("click", () => { $("#formSolde").hidden = !$("#formSolde").hidden; });
  $("#enregSolde").addEventListener("click", async () => {
    let n = 0; const date = $("#soldeDate").value || aujourdhui();
    for (const d of SUIVIES) {
      const m = nombre($("#solde" + d).value);
      if (m === null) continue;
      if (m < 0) return toast("Solde négatif impossible");
      await enregistrer({ uid: uuid(), type: "solde", date, montant: m, devise: d, categorie: null, sous_categorie: null, libelle: null, voyage_id: null,
        montant_eur: null, montant_recu: null, devise_recue: null, photo: null, credit_id: null, credit_nom: null, credit_type: null, sens: null,
        envoye: false, cree: new Date().toISOString() });
      n++;
    }
    if (!n) return toast("Saisis au moins un solde");
    toast("Solde enregistré ✓"); majSoldes(false); majRappel();
  });
}

// ---------- navigation ----------
$("#nav").addEventListener("click", e => { const b = e.target.closest("button"); if (b) montrer(b.dataset.vue); });
async function montrer(vue) {
  document.querySelectorAll("#nav button").forEach(b => b.classList.toggle("actif", b.dataset.vue === vue));
  $("#vue-saisie").hidden = vue !== "saisie"; $("#vue-liste").hidden = vue !== "liste"; $("#vue-reglages").hidden = vue !== "reglages";
  if (vue === "saisie") await majSoldes(false);
  if (vue === "liste") await dessinerListe();
  if (vue === "reglages") await dessinerReglages();
}

// ---------- liste ----------
const nomCredit = s => s.credit_nom || (((catalogue && catalogue.credits) || []).find(p => p.id === s.credit_id) || {}).nom || "Crédit";
const ICONES = { depense: "🧾", change: "🔄", vente: "💰", credit: "🤝", solde: "🧮" };
function resume(s) {
  if (s.type === "solde") return `${fmt(s.montant)} ${s.devise} en poche`;
  if (s.type === "credit") return `${s.sens === "recu" ? "+" : "−"}${fmt(s.montant)} ${s.devise} ${s.sens === "recu" ? "reçu" : "remboursé"}`;
  if (s.type === "change") return `${fmt(s.montant)} ${s.devise} → ${fmt(s.montant_recu)} ${s.devise_recue}`;
  return `${s.type === "vente" ? "+" : "−"}${fmt(s.montant)} ${s.devise}`;
}
async function dessinerListe() {
  const toutesS = (await toutes()).sort((a, b) => b.date.localeCompare(a.date) || b.cree.localeCompare(a.cree));
  const aEnvoyer = toutesS.filter(s => !s.envoye);
  const totaux = {};
  for (const s of aEnvoyer) if (s.type !== "change" && s.type !== "solde") { const k = s.devise; totaux[k] = (totaux[k] || 0) + (s.type === "vente" || s.sens === "recu" ? s.montant : -s.montant); }
  let h = `<p class="petit">${aEnvoyer.length} saisie(s) à envoyer · ` +
    (Object.keys(totaux).length ? Object.entries(totaux).map(([d, v]) => `${v >= 0 ? "+" : "−"}${fmt(Math.abs(v))} ${d}`).join(" · ") : "aucun montant") + "</p>";
  if (!toutesS.length) h += `<p class="petit">Aucune saisie pour l'instant.</p>`;
  for (const s of toutesS) {
    h += `<div class="carte ${s.envoye ? "verrou" : ""}"><div class="rangee"><h3>${ICONES[s.type]} ${esc(s.type === "solde" ? "Solde compté" : s.type === "credit" ? nomCredit(s) + (s.libelle ? " · " + s.libelle : "") : (s.libelle || "Change"))}</h3><span class="m">${esc(resume(s))}</span></div>
      <div class="petit">${s.date}${s.categorie ? " · " + esc(s.categorie) + " › " + esc(s.sous_categorie) : ""}${s.voyage_id ? " · ✈️" : ""}${s.photo ? " · 📷" : ""}${s.envoye ? " · 🔒 envoyée" : ""}</div>`;
    if (!s.envoye) h += `<div class="actions">${s.type === "solde" ? "" : `<button data-edit="${s.uid}">✏️ Modifier</button>`}<button class="danger" data-del="${s.uid}">🗑 Supprimer</button></div>`;
    h += "</div>";
  }
  const v = $("#vue-liste"); v.innerHTML = h;
  v.querySelectorAll("[data-edit]").forEach(b => b.addEventListener("click", async () => {
    edition = (await toutes()).find(s => s.uid === b.dataset.edit); typeCourant = edition.type; await montrer("saisie"); dessinerForm();
  }));
  v.querySelectorAll("[data-del]").forEach(b => b.addEventListener("click", async () => {
    if (confirm("Supprimer cette saisie ?")) { await supprimer(b.dataset.del); await dessinerListe(); majRappel(); majSoldes(false); }
  }));
}

// ---------- export / catalogue ----------
const csvCase = v => { const t = v == null ? "" : String(v); return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
const COLONNES = ["uid", "type", "date", "montant", "devise", "categorie", "sous_categorie", "libelle", "voyage_id", "montant_eur", "montant_recu", "devise_recue", "photo", "credit_id", "credit_nom", "sens", "credit_type"];
async function construireZip(tout) {
  const locales = await toutes();
  const lignes = locales.filter(s => tout || !s.envoye).sort((a, b) => a.date.localeCompare(b.date));
  if (!lignes.length) return null;
  // Solde compté = espèces au moment du comptage ; l'outil compare des fins de journée : on ajoute ce qui a été saisi
  // le même jour après le comptage. On n'envoie que le dernier solde de chaque jour et de chaque devise.
  const derniers = new Map();
  for (const s of lignes.filter(x => x.type === "solde")) { const k = s.date + s.devise; if (!derniers.has(k) || derniers.get(k).cree < s.cree) derniers.set(k, s); }
  const aEnvoyer = lignes.filter(s => s.type !== "solde" || derniers.get(s.date + s.devise) === s);
  for (const s of aEnvoyer) if (s.type === "solde") {
    const fin = s.montant + locales.filter(x => x.type !== "solde" && x.date === s.date && x.cree > s.cree).reduce((t, x) => t + effet(x, s.devise), 0);
    s.montant_export = Math.max(0, Math.round(fin * 100) / 100);
  }
  const enc = new TextEncoder(), fichiers = [];
  const csv = [COLONNES.join(",")];
  for (const s of aEnvoyer) {
    const nomPhoto = s.photo ? `${s.uid}.jpg` : "";
    csv.push(COLONNES.map(c => csvCase(c === "photo" ? nomPhoto : c === "montant" && s.type === "solde" ? s.montant_export : s[c])).join(","));
    if (s.photo) fichiers.push({ nom: `photos/${nomPhoto}`, octets: new Uint8Array(await s.photo.arrayBuffer()) });
  }
  fichiers.unshift({ nom: "saisies.csv", octets: enc.encode("﻿" + csv.join("\n") + "\n") });
  return { blob: Zip.creer(fichiers), uids: lignes.map(s => s.uid), nom: `especes_${aujourdhui()}.zip`, nb: aEnvoyer.length };
}
async function dessinerReglages() {
  const toutesS = await toutes(), n = toutesS.filter(s => !s.envoye).length;
  const cat = catalogue ? `Catalogue du ${esc(catalogue.genere_le)} : ${catalogue.categories.length} catégories, ${catalogue.voyages.length} voyage(s), ${(catalogue.credits || []).length} crédit(s), ${(catalogue.personnes || []).length} autre(s) personne(s)/organisme(s), devises ${esc(catalogue.devises.join(", "))}.` : "Aucun catalogue chargé.";
  const der = reglages.derniere_export ? `Dernier export : ${reglages.derniere_export.slice(0, 10)}` : "Jamais exporté";
  $("#vue-reglages").innerHTML = `
    <div class="carte"><h3>📦 Envoyer les saisies au PC</h3>
      <p class="petit">${n} saisie(s) à envoyer · ${esc(der)}. Dépose le ZIP dans l'outil : onglet Import › 4. Espèces › Saisies du téléphone.</p>
      <button class="gros" id="exporter" ${n ? "" : "disabled"}>Préparer le ZIP</button>
      <button class="gros secondaire" id="exporterTout" ${toutesS.length ? "" : "disabled"}>Tout réexporter (sauvegarde)</button>
      <div id="resultatExport"></div></div>
    <div class="carte"><h3>📱 Catalogue</h3><p class="petit">${cat}</p>
      <label class="champ">Charger catalogue_cash.json (exporté depuis l'outil)<input type="file" id="fichierCat" accept=".json,application/json"></label></div>
    <div class="carte"><h3>ℹ️ À savoir</h3><p class="petit">Tes saisies sont gardées dans ce navigateur : n'efface pas ses données et exporte au moins une fois par mois.
      Une saisie envoyée est verrouillée ici ; les corrections se font ensuite sur le PC.</p></div>`;
  $("#exporter").addEventListener("click", () => preparerExport(false));
  $("#exporterTout").addEventListener("click", () => preparerExport(true));
  $("#fichierCat").addEventListener("change", chargerCatalogue);
}
async function preparerExport(tout) {
  const z = await construireZip(tout); if (!z) return toast("Rien à exporter");
  dernierZip = z;
  const url = URL.createObjectURL(z.blob), peutPartager = navigator.canShare && navigator.canShare({ files: [new File([z.blob], z.nom, { type: "application/zip" })] });
  $("#resultatExport").innerHTML = `<p class="petit">${z.nb} saisie(s) dans ${esc(z.nom)} (${Math.round(z.blob.size / 1024)} Ko).</p>
    <a class="gros" style="display:block;text-align:center;text-decoration:none" id="telecharger" href="${url}" download="${esc(z.nom)}">⬇ Télécharger le ZIP</a>
    ${peutPartager ? `<button class="gros secondaire" id="partager">📤 Partager (Drive, mail…)</button>` : ""}
    <button class="gros secondaire" id="verrouiller">🔒 C'est bien enregistré : verrouiller ces saisies</button>`;
  if (peutPartager) $("#partager").addEventListener("click", () => navigator.share({ files: [new File([z.blob], z.nom, { type: "application/zip" })], title: "Saisies espèces" }).catch(() => {}));
  $("#verrouiller").addEventListener("click", async () => {
    for (const uid of z.uids) { const s = (await toutes()).find(x => x.uid === uid); if (s) { s.envoye = true; await enregistrer(s); } }
    reglages.derniere_export = new Date().toISOString(); ecrire("esp_reglages", reglages);
    toast("Saisies verrouillées 🔒"); await dessinerReglages(); majRappel();
  });
}
async function chargerCatalogue(ev) {
  const f = ev.target.files[0]; if (!f) return;
  try {
    const c = JSON.parse(await f.text());
    if (!c || !Array.isArray(c.categories) || !Array.isArray(c.devises)) throw new Error("format");
    catalogue = c; ecrire("esp_catalogue", c);
    if (!devises().includes(reglages.devise)) reglages.devise = "EUR";
    ecrire("esp_reglages", reglages); remplirPays(); dessinerForm(); await dessinerReglages(); toast("Catalogue chargé ✓");
  } catch { toast("Fichier de catalogue invalide"); }
}

// ---------- rappel ----------
async function majRappel() {
  const r = $("#rappel"), a = (await toutes()).filter(s => !s.envoye);
  if (!a.length) { r.hidden = true; return; }
  const ref = reglages.derniere_export || a.map(s => s.cree).sort()[0];
  const jours = Math.floor((Date.now() - new Date(ref).getTime()) / 86400000);
  if (jours > JOURS_RAPPEL) { r.hidden = false; r.textContent = `⚠️ ${a.length} saisie(s) non exportée(s) depuis ${jours} jours : pense à exporter (onglet Export).`; }
  else r.hidden = true;
}

// ---------- démarrage ----------
(async () => {
  await ouvrirBD();
  remplirPays(); dessinerForm(); majRappel(); majSoldes(false);
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
})();
