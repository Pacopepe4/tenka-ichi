// Cartas superespeciales (data-proyecto/cartas-especiales.json; la primera, ESPECIAL-LIVIR, el 01/12/2026): estéticas
// como la conmemorativa y, con «regalo: true», una para cada cuenta registrada, una sola vez aunque la web se reinicie
// o se despliegue con dos instancias a la vez (regalarEspeciales en server/gacha.js)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROLES = ['TOP', 'JUNGLA', 'MEDIO', 'ADC', 'SUPPORT'];
const F = '2026-12-01T18:00:00.000Z';
let carpeta, g;
const mov = (id, usuario, tipo, detalle, cantidad, rareza = '') => ({ fecha: F, id, usuario, tipo, detalle, cantidad, rareza });
const suyas = id => Object.fromEntries(g.estadoUsuario(id).cartas.map(c => [c.id, c.cantidad]));

// Ana y Beto tienen cuenta (Beto ya tiene la de LIVIR); Carla solo ha canjeado en Kick, sin entrar nunca
const REGISTRO = [mov('d-ana', 'Ana', 'alta', '', 3), mov('d-beto', 'Beto', 'alta', '', 3),
  mov('d-beto', 'Beto', 'premio-carta', 'ESPECIAL-LIVIR', 1, 'ESPECIAL'), mov('kick-9', 'Carla', 'canje', 'canje-1', 1)];

before(async () => {
  carpeta = await mkdtemp(path.join(os.tmpdir(), 'tenka-especiales-'));
  const archivo = n => path.join(carpeta, n);
  const plantillas = JSON.parse(await readFile(path.join(RAIZ, 'data-proyecto', 'plantillas.json'), 'utf8'));
  for (const c of Object.values(plantillas)) c.jugadores = Array(5).fill('');
  plantillas.KAIJU.jugadores = ['Gojirasu', 'Kage', 'Mizuchi', 'Hayate', 'Tsuru'];
  await writeFile(archivo('plantillas.json'), JSON.stringify(plantillas));
  await writeFile(archivo('tierlist.json'), JSON.stringify({ equipos: {}, jugadores: Object.fromEntries(ROLES.map(r => [`KAIJU-${r}`, 'C'])) }));
  await writeFile(archivo('especiales.json'), JSON.stringify([
    { id: 'ESPECIAL-LIVIR', nombre: 'LIVIR', subtitulo: 'EL MANIPULADOR', regalo: true },
    { id: 'ESPECIAL-OTRA', nombre: 'OTRA', subtitulo: 'Sin regalo' },
    { id: 'MAL-NOMBRE', nombre: 'No vale' },   // sin «ESPECIAL-» delante: se descarta
  ]));
  await mkdir(path.join(carpeta, 'cartas', 'fullart'), { recursive: true });
  await writeFile(path.join(carpeta, 'cartas', 'fullart', 'ESPECIAL-LIVIR.webp'), 'webp');
  for (const [n, contenido] of [['boosts.json', '[]'], ['campeones.json', '{}'], ['legacy.json', '[]'], ['gacha.json', JSON.stringify(REGISTRO)]]) await writeFile(archivo(n), contenido);
  for (const k of Object.keys(process.env)) if (/^(GOOGLE_|RENDER|GACHA_)/.test(k)) delete process.env[k];
  Object.assign(process.env, { CARPETA_DATOS: carpeta, ARCHIVO_PLANTILLAS: archivo('plantillas.json'), ARCHIVO_BOOSTS: archivo('boosts.json'),
    ARCHIVO_CAMPEONES: archivo('campeones.json'), ARCHIVO_LEGACY: archivo('legacy.json'), ARCHIVO_ESPECIALES: archivo('especiales.json'),
    CARPETA_CARTAS: path.join(carpeta, 'cartas') });
  const { cargarPlantillas } = await import('../server/plantillas.js');
  const { cargarTierlist } = await import('../server/tierlist.js');
  g = await import('../server/gacha.js');
  await cargarPlantillas();
  await cargarTierlist();
  await g.cargarGacha();
});
after(() => rm(carpeta, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

test('la carta de LIVIR: superespecial, a carta completa, fuera del sorteo y del álbum', () => {
  const cat = g.catalogo(), livir = cat.find(c => c.id === 'ESPECIAL-LIVIR');
  assert.deepEqual([livir.tipo, livir.tier, livir.nombre, livir.subtitulo, livir.peso, livir.clan, livir.rol],
    ['especial', 'ESPECIAL', 'LIVIR', 'EL MANIPULADOR', 0, null, null]);
  assert.match(livir.fullart, /^\/cartas\/fullart\/ESPECIAL-LIVIR\.webp\?v=/);
  assert.equal('regalo' in livir, false, 'lo del regalo no sale a la página');
  assert.deepEqual(cat.filter(c => c.tipo === 'especial').map(c => c.id), ['ESPECIAL-LIVIR', 'ESPECIAL-OTRA'], 'sin las mal escritas');
  assert.equal(g.esEstetica(livir), true);
  assert.equal(g.cartasDeColeccion(cat).some(c => c.tipo === 'especial'), false, 'no cuenta en «Tienes X de Y»');
});

test('se regala a cada cuenta registrada que no la tenga, una sola vez', async () => {
  assert.deepEqual(await g.regalarEspeciales(), [{ carta: 'ESPECIAL-LIVIR', cuentas: 1 }], 'solo a Ana: Beto ya la tenía y Carla no tiene cuenta');
  assert.deepEqual(suyas('d-ana'), { 'ESPECIAL-LIVIR': 1 });
  assert.deepEqual(suyas('d-beto'), { 'ESPECIAL-LIVIR': 1 });
  assert.deepEqual(suyas('kick-9'), {});
  assert.equal(g.estadoUsuario('d-ana').sobres, 3, 'no da tiradas');
  assert.equal(await g.regalarEspeciales(), null, 'la segunda vez no hace nada');
});

test('tras reiniciar la web no se vuelve a regalar, y aunque el premio quede apuntado dos veces nadie tiene dos', async () => {
  await g.cargarGacha();
  assert.equal(await g.regalarEspeciales(), null);
  // Lo que dejarían dos instancias a la vez: el mismo regalo apuntado dos veces
  const archivo = path.join(carpeta, 'gacha.json');
  const registro = JSON.parse(await readFile(archivo, 'utf8'));
  await writeFile(archivo, JSON.stringify([...registro, ...registro.filter(e => e.tipo === 'premio-carta' || e.tipo === 'regalo-especial')]));
  await g.cargarGacha();
  assert.deepEqual([suyas('d-ana'), suyas('d-beto')], [{ 'ESPECIAL-LIVIR': 1 }, { 'ESPECIAL-LIVIR': 1 }]);
});

test('no se funde, ni por tirada ni por tier', async () => {
  await assert.rejects(g.fundirRepetidas({ id: 'd-ana', nombre: 'Ana' }, { 'ESPECIAL-LIVIR': 5 }), /copias que te sobran/);
  await assert.rejects(g.fundirPorTier({ id: 'd-ana', nombre: 'Ana' }, { 'ESPECIAL-LIVIR': 3 }), /jugador o BOOST/);
});

test('con «desde» en el futuro no existe ni se regala; al llegar la hora sale y se regala', async () => {
  const archivo = path.join(carpeta, 'especiales.json');
  const base = JSON.parse(await readFile(archivo, 'utf8'));
  const futura = { id: 'ESPECIAL-FUTURA', nombre: 'FUTURA', regalo: true, desde: new Date(Date.now() + 3600e3).toISOString() };
  await writeFile(archivo, JSON.stringify([...base, futura]));
  await g.cargarGacha();
  assert.equal(g.catalogo().some(c => c.id === 'ESPECIAL-FUTURA'), false, 'antes de su hora no sale en el catálogo');
  assert.equal(await g.regalarEspeciales(), null, 'ni se regala');
  await writeFile(archivo, JSON.stringify([...base, { ...futura, desde: new Date(Date.now() - 1000).toISOString() }]));
  await g.cargarGacha();
  assert.equal(g.catalogo().some(c => c.id === 'ESPECIAL-FUTURA'), true);
  assert.deepEqual(await g.regalarEspeciales(), [{ carta: 'ESPECIAL-FUTURA', cuentas: 2 }]);
});
