'use strict';

/**
 * frame-diff.js — détection de changement d'écran (repris de Sarra-Ocr1, frameSampler.js).
 *
 * L'image est ramenée à une grille 32×32 en niveaux de gris ; deux grilles sont comparées par leur écart
 * absolu moyen (0–255). Une image n'est « significative » que si l'écart dépasse le seuil : un écran qui
 * ne bouge pas n'envoie rien.
 */

const GRID_WIDTH = 32;
const GRID_HEIGHT = 32;
const GRID_SIZE = GRID_WIDTH * GRID_HEIGHT;
const DEFAULT_DIFF_THRESHOLD = 15;

/** Moyenne R, V, B de chaque pixel d'un tampon à 4 octets par pixel (RGBA ou BGRA : l'ordre est sans effet). */
function computeGrayGridFromRGBA(data, width = GRID_WIDTH, height = GRID_HEIGHT) {
  const grid = new Array(width * height);
  for (let i = 0; i < width * height; i += 1) {
    const base = i * 4;
    grid[i] = (data[base] + data[base + 1] + data[base + 2]) / 3;
  }
  return grid;
}

/** Écart absolu moyen entre deux grilles de même taille ; 0 si elles sont inutilisables. */
function computeDiff(gridA, gridB) {
  if (!Array.isArray(gridA) || !Array.isArray(gridB) || gridA.length !== gridB.length || gridA.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < gridA.length; i += 1) sum += Math.abs(gridA[i] - gridB[i]);
  return sum / gridA.length;
}

module.exports = { GRID_WIDTH, GRID_HEIGHT, GRID_SIZE, DEFAULT_DIFF_THRESHOLD, computeGrayGridFromRGBA, computeDiff };
