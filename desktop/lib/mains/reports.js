'use strict';

/**
 * reports.js — écriture des rapports dans Documents\Sarra (cahier V2.2, §6 : write_report).
 *
 * Le nom du fichier est fabriqué ici (date, heure, titre simplifié) : le modèle ne choisit jamais un chemin.
 * Un fichier existant n'est jamais écrasé (création exclusive, suffixe -2, -3…).
 */

const fs = require('fs');
const path = require('path');

const MAX_BYTES = 512 * 1024;

function slugify(title) {
  const slug = String(title == null ? '' : title)
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return slug || 'rapport';
}

const pad = (n) => String(n).padStart(2, '0');

function baseName(date, title) {
  const d = date instanceof Date ? date : new Date(date);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}_${slugify(title)}`;
}

function createReportStore({ dir, fsImpl = fs, now = Date.now } = {}) {
  if (!dir || typeof dir !== 'string') throw new TypeError('createReportStore: dossier requis');
  const root = path.resolve(dir);

  async function createExclusive(stem, ext, data) {
    await fsImpl.promises.mkdir(root, { recursive: true });
    for (let i = 1; i <= 50; i += 1) {
      const name = `${stem}${i === 1 ? '' : `-${i}`}${ext}`;
      const full = path.join(root, name);
      if (path.dirname(full) !== root || path.basename(full) !== name) throw new Error('nom de fichier refusé');
      try {
        await fsImpl.promises.writeFile(full, data, { flag: 'wx' });
        return { name, full };
      } catch (error) {
        if (!error || error.code !== 'EEXIST') throw error;
      }
    }
    throw new Error('trop de fichiers portant le même nom');
  }

  /** @returns {Promise<{ok:true,file:string,stem:string,bytes:number}|{ok:false,error:string}>} */
  async function saveMarkdown({ title, markdown }) {
    const data = Buffer.from(String(markdown == null ? '' : markdown), 'utf8');
    if (!data.length) return { ok: false, error: 'Rapport vide.' };
    if (data.length > MAX_BYTES) return { ok: false, error: 'Rapport trop volumineux.' };
    try {
      const stem = baseName(new Date(now()), title);
      const { name } = await createExclusive(stem, '.md', data);
      return { ok: true, file: name, stem: name.replace(/\.md$/, ''), bytes: data.length };
    } catch (error) {
      return { ok: false, error: `Écriture impossible dans le dossier des rapports : ${error && error.code ? error.code : 'erreur'}` };
    }
  }

  /** Écrit le PDF à côté du Markdown, sous le même nom. */
  async function savePdf({ stem, buffer }) {
    if (!Buffer.isBuffer(buffer) || !buffer.length) return { ok: false, error: 'PDF vide.' };
    if (!/^[0-9A-Za-z_-]+$/.test(String(stem))) return { ok: false, error: 'Nom de fichier refusé.' };
    try {
      const { name } = await createExclusive(stem, '.pdf', buffer);
      return { ok: true, file: name, bytes: buffer.length };
    } catch (error) {
      return { ok: false, error: `Écriture du PDF impossible : ${error && error.code ? error.code : 'erreur'}` };
    }
  }

  return { saveMarkdown, savePdf, dir: root };
}

module.exports = { createReportStore, slugify, baseName, MAX_BYTES };
