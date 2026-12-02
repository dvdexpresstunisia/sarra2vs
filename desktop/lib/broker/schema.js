'use strict';

/**
 * schema.js — validation stricte des arguments d'outils (sous-ensemble de JSON Schema).
 *
 * Règles :
 *  - un argument non déclaré est refusé (pas d'ignorance silencieuse : `pressEnter` fait échouer l'appel) ;
 *  - la valeur rendue est une copie qui ne contient que les propriétés déclarées ;
 *  - types supportés : object, string, number, integer, boolean ;
 *  - contraintes : required, enum, minLength, maxLength, pattern, minimum, maximum.
 */

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function fail(error) {
  return { ok: false, error };
}

function validateValue(spec, value, path) {
  switch (spec.type) {
    case 'string': {
      if (typeof value !== 'string') return fail(`${path} doit être du texte`);
      if (value.includes('\u0000')) return fail(`${path} contient un caractère interdit`);
      if (spec.minLength != null && value.length < spec.minLength) return fail(`${path} est trop court`);
      if (spec.maxLength != null && value.length > spec.maxLength) {
        return fail(`${path} est trop long (${spec.maxLength} caractères au maximum)`);
      }
      if (spec.enum && !spec.enum.includes(value)) return fail(`${path} doit être l'une des valeurs : ${spec.enum.join(', ')}`);
      if (spec.pattern && !new RegExp(spec.pattern).test(value)) return fail(`${path} a un format invalide`);
      return { ok: true, value };
    }
    case 'number':
    case 'integer': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return fail(`${path} doit être un nombre`);
      if (spec.type === 'integer' && !Number.isInteger(value)) return fail(`${path} doit être un entier`);
      if (spec.minimum != null && value < spec.minimum) return fail(`${path} est trop petit`);
      if (spec.maximum != null && value > spec.maximum) return fail(`${path} est trop grand`);
      return { ok: true, value };
    }
    case 'boolean':
      return typeof value === 'boolean' ? { ok: true, value } : fail(`${path} doit être vrai ou faux`);
    case 'object':
      return validateObject(spec, value, path);
    default:
      return fail(`${path} : type de schéma inconnu (${spec.type})`);
  }
}

function validateObject(schema, value, path) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return fail(`${path} doit être un objet`);
  const properties = schema.properties || {};
  const required = schema.required || [];
  const out = {};

  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key) || !hasOwn(properties, key)) return fail(`argument inattendu : ${key}`);
  }
  for (const key of required) {
    if (!hasOwn(value, key) || value[key] === undefined) return fail(`argument manquant : ${key}`);
  }
  for (const key of Object.keys(properties)) {
    if (!hasOwn(value, key) || value[key] === undefined) continue;
    const res = validateValue(properties[key], value[key], key);
    if (!res.ok) return res;
    out[key] = res.value;
  }
  return { ok: true, value: out };
}

/** @returns {{ok:true,value:object}|{ok:false,error:string}} */
function validate(schema, value) {
  const root = schema && schema.type ? schema : { type: 'object', properties: {}, required: [] };
  return validateObject(root, value == null ? {} : value, 'arguments');
}

/** Représentation canonique (clés triées) : sert à l'empreinte d'une action. */
function canonicalize(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalize(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value === undefined ? null : value);
}

/** Convertit un schéma en déclaration de fonction pour l'API Gemini Live. */
function toGeminiParameters(schema) {
  const convert = (spec) => {
    const out = { type: String(spec.type || 'object').toUpperCase() };
    if (spec.description) out.description = spec.description;
    if (spec.enum) out.enum = spec.enum.slice();
    if (spec.type === 'object') {
      out.properties = {};
      for (const [key, child] of Object.entries(spec.properties || {})) out.properties[key] = convert(child);
      if (spec.required && spec.required.length) out.required = spec.required.slice();
    }
    return out;
  };
  return convert(schema || { type: 'object', properties: {} });
}

module.exports = { validate, canonicalize, toGeminiParameters };
