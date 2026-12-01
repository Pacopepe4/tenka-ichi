// Servidor de TENKA ICHI Draft: sirve el overlay y el panel, mantiene el estado del
// enfrentamiento y lo reparte en directo por WebSocket a todas las pantallas abiertas.
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { crearSalasRealizador } from './realizador.js';
import { recibirAdelanto } from './adelanto.js';
import { conectar, codigoDeEnlace, destinoDeSlot } from './draftcore.js';
import { cargar, guardarPartida, todas } from './registro.js';
import { competicion } from './competicion.js';
import { cargarCalendario, calendarioActual, temporadaSimulada, sortearCalendario } from './calendario.js';
import { crearSorteo } from './sorteo.js';
import { TEMPORADA } from './formato.js';
import { statsCampeon, statsLiga } from './stats.js';
import { CLANES, ROLES } from './clanes.js';
import { cargarPlantillas, plantilla, guardarPlantilla, refrescarPlantillas } from './plantillas.js';
import { estadoHoja } from './sheets.js';
import { cargarTierlist, vistaTierlist, ponerTier } from './tierlist.js';
import { cargarAjustes, ajuste, guardarAjustes } from './ajustes.js';
import { cargarTierlistsPublico, candidatos, tierlistDe, guardarTierlistPublico } from './mitierlist.js';
import { aplicarImportaciones } from './importaciones.js';
import { cargarGacha, catalogo, cartasDeColeccion, probabilidades, abrirSobre, abrirSobres, fundirPorTier, darAlta, darSobres, estadoUsuario, buscarUsuario, resumenGacha, fundirRepetidas,
  vincularTwitch, desvincularTwitch, vincularKick, desvincularKick, sobresListos, reparto, estrenarTemporada, estadoTemporada, regalarEspeciales,
  PESOS, CARTAS_POR_SOBRE, SOBRES_INICIALES, REPETIDAS_POR_SOBRE, PROBABILIDAD_LEGACY, CARPETA_ARTE, reversosCartas,
  GARANTIA_A, GARANTIA_S, MAXIMO_TIRADAS, REPETIDAS_POR_MEJORA, TIER_SIGUIENTE, CARTAS_CONMEMORATIVA } from './gacha.js';
import { crearCodigo, cerrarCodigo, mostrarCodigo, estadoCodigo, codigoEnPantalla, canjearCodigo as canjearCodigoDirecto } from './codigos.js';
import { estadoJornadas, terminarJornada, jornadasCerradas, premiosPublicos } from './jornada.js';
import { torneo } from './torneo-web.js';
import { clasificacionJornada } from './fantasy.js';
import { previa, fichaJugador, fichaClan } from './previa.js';
import { cargarCanal, conectarCanal, cambiarCoste, sondear, sondearSiHaceFalta, estadoCanal, SCOPE_CANAL, alCambiarCanal, idCanalTwitch, conTokenCanal } from './canal.js';
import { cargarCanalKick, conectarCanalKick, cambiarCosteKick, recogerCanjesKick, estadoCanalKick, asegurarSuscripciones, SCOPE_CANAL_KICK } from './canal-kick.js';
import { atenderWebhookKick, alAlertar, alertaDePrueba, contextoComandos, cargarBotKick, conectarBotKick, quitarBotKick, estadoBotKick, estadoDirectoKick, SCOPE_BOT_KICK } from './kick-bot.js';
import { textoPartido } from './comandos-kick.js';
import { cargarCronicas, cronicaDe, publicarCronica, estadoCronicas, claveRealizador, MAXIMO_TEXTO, todasLasCronicas, alGuardarCronica } from './cronicas.js';
import { crearBase, crearEmbeddings, crearContexto } from './contexto.js';
import { crearSincronizacion } from './contexto-fuentes.js';
import { crearPreguntasChat } from './preguntas-chat.js';
import { crearChatTwitch, textoChatTwitch } from './twitch-chat.js';
import { formatoTemporada } from './competicion.js';
import { kickActivo, pkce, urlAutorizar as urlAutorizarKick, canjearCodigo as canjearCodigoKick, usuarioDeToken as usuarioDeKick, CANAL_KICK } from './kick.js';
import { firmar, verificar, leerCookies, ponerCookie, cifrar, descifrar } from './sesion.js';
import { twitchActivo, urlAutorizar, canjearCodigo, usuarioDeToken, usuarioPorNombre, CANAL, helix } from './twitch.js';
import { loginDiscordActivo, urlAutorizarDiscord, sesionDeDiscord } from './entrada-discord.js';
import crypto from 'node:crypto';
import { cargarFantasy, infoFantasy, cambiarAlineacion, guardarEstadisticas, cerrarAlineaciones, alineacionesCerradas, puntosDeJugadores } from './fantasy.js';
import { atenderPublicacion, discordActivo, publicarCronica as cronicaEnDiscord, resultadosDiscordActivo } from './discord.js';
import { crearComandos } from './discord-comandos.js';
import { cargarPartida, recibir as recibirPartida, resumen as resumenPartida, empezarPrueba, pararPrueba, enPrueba, olvidarPartida,
  ponerContexto, marcarObjetivo, deshacerMarca, ajustarIngame } from './partida.js';
import { DESCARGAS, zipDescarga, versionRealizador } from './descargas.js';
import { fotoEstado, restaurarEstado, guardarEstadoSiCambia, guardarEstadoYa, estadoYaGuardado, camaraLineas } from './estado-guardado.js';
import { VISTAS, clavePartida, vistaAutomatica, fotoFinal, fotoFinalDelDraft, completarFinal } from './vista.js';

// Clanes con su plantilla actual (lema, descripción, jugadores) para las páginas
const clanesConPlantilla = () => CLANES.map(c => ({ ...c, ...plantilla(c.id) }));

const PUERTO = Number(process.env.PORT) || 3000;
const CLAVE = process.env.PANEL_CLAVE || 'tenkaichi';
// El calendario sorteado queda para siempre: con uno guardado no se puede sortear otro encima, solo ensayar
const YA_SORTEADO = 'El calendario ya está sorteado y guardado para siempre: solo se pueden hacer ensayos';
// Freno de la entrada del panel: tras 10 contraseñas malas desde la misma dirección, 10 minutos sin poder probar
const FRENO_CLAVE = { fallos: 10, ventana: 10 * 60 * 1000 };
const fallosClave = new Map();
const PUBLICO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

const vacio = () => ({ azul: Array(5).fill(null), rojo: Array(5).fill(null) });

const estado = {
  config: { jornada: 'Jornada 1', fase: 'Fase de liga', formato: 'bo1', serie: 1, partida: 1 },
  equipos: {
    azul: { clan: 'NONAME', jugadores: Array(5).fill('') },
    rojo: { clan: 'NONAME', jugadores: Array(5).fill('') },
  },
  fuente: { enlace: '', codigo: null, conectado: false, error: null },
  draft: { turno: 0, activo: null, hover: null, tiempo: null, bans: vacio(), picks: vacio() },
  fearless: [],
  resultados: [],
  // Cámaras del overlay: cuántas se ven (0-4) y qué es cada una
  // tipo: 'caster', 'azul' o 'rojo' (sigue al clan de ese lado) o el id de un clan
  camaras: { cantidad: 0, lista: Array.from({ length: 4 }, () => ({ tipo: 'caster', nombre: '', detalle: '' })) },
  // Overlay de partida (/ingame/): el panel puede ocultarlo aunque llegue la partida del puente
  partidaVisible: true,
  // Qué enseña el overlay (/overlay/): 'draft', 'postdraft', 'partida' o 'final'. Lo decide vista.js según lo que va
  // pasando, salvo que el panel fuerce una (vista.forzada). vista.enPartida: hay una partida en marcha
  vistaOverlay: 'draft',
  vista: { forzada: null, enPartida: false },
  // La última partida tal como acabó, para la pantalla final (vista.js)
  final: null,
  // Jornada automática: las alineaciones se cierran solas al empezar y, al terminarla, hay sobres para los tres primeros
  // cerradaPara: la partida para la que ya se cerraron solas (una vez por partida: si el staff las abre, se quedan abiertas)
  jornadaAuto: { cerrar: true, premios: [3, 2, 1], cerradaPara: null },
  fantasy: { cerrado: false },
  // Código de directo que se enseña en el overlay: { texto, sobres, quedan (ms) } o nada (server/codigos.js)
  codigo: null,
  // El puente del PC del espectador solo busca la partida cuando se lo pide el panel (o al acabar el draft)
  buscarPartida: { activa: false, alAcabarDraft: true },
  // Grafismo que el panel saca encima de la partida: { tipo: 'lineas' | 'ficha' | 'oro', id, lado e indice (la ficha) } o nada
  grafico: null,
  // Avisos propios de objetivos en el overlay (dragón, Barón, torres, multikills…). Encendidos de fábrica desde el 10/11:
  // la antena del realizador ya no enseña los anuncios del centro del LoL, los saca el overlay. Apagados, no sale ninguno
  avisosPropios: true,
  // Marcador de partida: estilo (solo queda el A, «Placas» de Gokudō) e interruptores de lo nuevo, encendidos por defecto
  // (sirven para ocultar algo si no va bien, no para tener que activarlo). oroIngresos apagado vuelve al valor de los objetos.
  // camaras: las cámaras de los casters en partida, que sí hay que activar: huecos transparentes como los del draft, por
  // su cuenta (no dependen del línea por línea), con el nombre y el detalle del panel. La primera, abajo a la izquierda
  // (Livir); la segunda (22/11), entre el línea por línea y el minimapa, para un segundo caster (Istar)
  ingame: { estilo: 'a', puntosFantasy: true, resumenPelea: true, oroIngresos: true,
    camaras: [{ activa: false, nombre: '', detalle: '' }, { activa: false, nombre: '', detalle: '' }] },
  aviso: null,
  hoja: { configurada: false, ok: false, error: null, cuenta: null },
};

// ---------- reparto en directo ----------
const clientes = new Set();
let quiereDraftCore = false;  // el panel ha pedido estar conectado a DraftCore: tras un reinicio se vuelve a conectar
const fotoActual = () => fotoEstado(estado, { draftcore: quiereDraftCore });
function emitir() {
  // La partida necesita los jugadores y los picks del panel para saber quién juega cada línea
  ponerContexto({ nombres: { azul: estado.equipos.azul.jugadores, rojo: estado.equipos.rojo.jugadores }, picks: estado.draft.picks });
  actualizarVista();
  estado.fantasy.cerrado = alineacionesCerradas();
  const codigo = codigoEnPantalla();
  estado.codigo = codigo ? { texto: codigo.texto, sobres: codigo.sobres, quedan: codigo.caduca - Date.now() } : null;
  guardarEstadoSiCambia(fotoActual);
  // Qué cámaras de los casters están de verdad en el aire (EGM 22/11, B5): marcadas en el panel, con partida en marcha y
  // el marcador a la vista. Es lo mismo que pinta el overlay; el relé del PC 2 enciende las webcams con esto y no con
  // la casilla sola (si no, al acabar la partida o al cortarse el puente salían sin marco)
  estado.camarasEnAire = (estado.ingame?.camaras || []).map(c => Boolean(c?.activa && partidaActiva && estado.partidaVisible !== false));
  const msg = JSON.stringify({ tipo: 'estado', estado });
  for (const ws of clientes) if (ws.readyState === 1 && !CANALES_SUELTOS.has(ws.canal)) ws.send(msg);
}

// El sorteo del calendario en directo (server/sorteo.js) llega a todas las pantallas. La portada solo pide este
// canal (/ws?canal=sorteo): no necesita el estado del draft y así no se lo mandamos a cada visitante
const sorteo = crearSorteo({ guardar: e => guardarAjustes({ sorteo_en_curso: e ? JSON.stringify(e) : null }) });
sorteo.alCambiar(v => {
  const msg = JSON.stringify({ tipo: 'sorteo', sorteo: v });
  for (const ws of clientes) if (ws.readyState === 1 && ws.canal !== 'alertas') ws.send(msg);
});

// Canales de /ws que no reciben el estado del draft ni la partida: la portada (sorteo) y las alertas de Kick en OBS (alertas)
const CANALES_SUELTOS = new Set(['sorteo', 'alertas']);
// Alertas de Kick (seguidores, subs, regalos y kicks: server/kick-bot.js) para la fuente de OBS /alertas/
alAlertar(alerta => {
  const msg = JSON.stringify({ tipo: 'alerta', alerta: { ...alerta, id: crypto.randomUUID() } });
  for (const ws of clientes) if (ws.readyState === 1 && ws.canal === 'alertas') ws.send(msg);
});
// Lo que contestan los comandos del chat de Kick que necesitan el fantasy o el calendario
// Los partidos con la hora o el día cambiados en el panel (server/torneo.js): mandan sobre la hora de la temporada en la
// portada, la cuenta atrás, el !partido de Kick y Twitch y lo que saben los tickets y el !pregunta (22/11: +30 min)
const cambiosHorario = () => { try { return torneo.cambios(); } catch (e) { console.error('Cambios de horario:', e.message); return {}; } };
const conCambios = d => ({ ...d, formato: { ...d.formato, cambios: cambiosHorario() } });
contextoComandos(() => ({
  clasificacion: () => infoFantasy(null).clasificacion,
  puesto: id => infoFantasy({ id }).yo?.puesto || null,
  partido: () => textoPartido({ formato: { ...formatoTemporada(), cambios: cambiosHorario() }, calendario: calendarioActual(), nombre: id => CLANES.find(c => c.id === id)?.nombre || id }),
  // !pregunta: SrDirector con IA (más abajo, con el contexto de los bots)
  preguntar: x => preguntasChat.responder(x),
}));

// La partida en directo va en su propio mensaje: llega cada segundo y no hace falta reenviar todo el estado
let partidaActiva = false, puenteConectado = false;
let numeroDesarmado = 0;  // última partida terminada que ya apagó la búsqueda
// Cada arranque del servidor tiene su sesión: si el puente estaba en plena partida y la web se reinicia
// (una actualización, Render), sigue con ella en lugar de quedarse en espera, salvo que el panel haya
// tocado la búsqueda desde el arranque
const SESION = crypto.randomUUID();
// La versión cambia con cada actualización de la web (en Render, el commit desplegado): las páginas abiertas
// la reciben al conectarse y, si no es la que cargaron, se recargan solas (el panel avisa)
const VERSION = process.env.RENDER_GIT_COMMIT || SESION;
let busquedaTocada = false;
function emitirPartida(partida = resumenPartida()) {
  const antes = partidaActiva;
  partidaActiva = partida.activo;
  puenteConectado = partida.puente.conectado;
  const cambia = seguirPartida(partida);
  const msg = JSON.stringify({ tipo: 'partida', partida });
  for (const ws of clientes) if (ws.readyState === 1 && !CANALES_SUELTOS.has(ws.canal)) ws.send(msg);
  // Al empezar o acabar la partida, el estado también (camarasEnAire depende de ello)
  if (cambia || antes !== partidaActiva) emitir();
}
// Si el puente deja de mandar datos, avisa al overlay para que se retire y al panel de que se ha cerrado
setInterval(() => {
  const p = resumenPartida();
  if ((partidaActiva && !p.activo) || puenteConectado !== p.puente.conectado) emitirPartida(p);
}, 3000);

// ---------- qué enseña el overlay ----------
const draftCompleto = d => ['azul', 'rojo'].every(l => d.picks[l].every(Boolean));
const ESPERA_POSTDRAFT_MS = Number(process.env.ESPERA_VISTA_MS) || 10000;  // el último pick se queda un momento antes del postdraft
const ESPERA_FINAL_MS = Number(process.env.ESPERA_VISTA_MS) || 10000;      // y el final de la partida, antes de la pantalla final
const REPLAY_MAX_MS = Number(process.env.REPLAY_MAX_MS) || 30000;          // REPLAY forzada desde el panel: se suelta sola
let soltarReplay = null;
let draftCompletoDesde = 0;
let fotoViva = null;                        // último resumen de la partida mientras estaba en marcha
let terminada = { numero: null, desde: 0 };  // la partida que ya ha dado su fin
let numeroDespachado = null;                 // la partida de la que el panel ya ha pasado página: no vuelve a dejar su final
const revisarEn = ms => { setTimeout(emitir, ms + 50).unref?.(); };

function actualizarVista() {
  const completo = draftCompleto(estado.draft);
  if (!completo) draftCompletoDesde = 0;
  else if (!draftCompletoDesde) { draftCompletoDesde = Date.now(); revisarEn(ESPERA_POSTDRAFT_MS); }
  const draftListo = completo && Date.now() - draftCompletoDesde >= ESPERA_POSTDRAFT_MS;
  const hayFinal = Boolean(estado.final && estado.final.clave === clavePartida(estado));
  estado.vistaOverlay = estado.vista.forzada || vistaAutomatica({ enPartida: estado.vista.enPartida, hayFinal, draftListo });
}

// La pantalla final solo se cambia si la partida ha cambiado (después del fin siguen llegando paquetes iguales)
function ponerFinal(nueva) {
  const igual = estado.final && JSON.stringify({ ...estado.final, cuando: 0 }) === JSON.stringify({ ...nueva, cuando: 0 });
  if (!igual) estado.final = nueva;
}

// Sigue la partida que manda el puente: mientras está en marcha, el overlay enseña el marcador; al acabar, guarda
// cómo ha quedado para la pantalla final. Devuelve si ha cambiado algo que haya que repartir
function seguirPartida(p) {
  const antes = JSON.stringify([estado.vista, estado.final]);
  if (p.activo) {
    fotoViva = p;
    if (p.terminada) {
      // El fin se enseña un momento con el marcador puesto y luego pasa a la pantalla final
      // (pasada la espera se vuelve a mirar la partida, por si el cliente ya no manda nada más)
      if (terminada.numero !== p.numero) {
        terminada = { numero: p.numero, desde: Date.now() };
        setTimeout(() => emitirPartida(), ESPERA_FINAL_MS + 50).unref?.();
      }
      if (p.numero !== numeroDespachado) ponerFinal(fotoFinal(p, estado, estado.final));
      if (Date.now() - terminada.desde >= ESPERA_FINAL_MS) estado.vista.enPartida = false;
    } else {
      estado.vista.enPartida = true;
      if (!p.prueba) cerrarAlineacionesAlEmpezar();
    }
  } else if (estado.vista.enPartida && p.puente.conectado && p.puente.estado !== 'partida') {
    // El puente sigue abierto y dice que el cliente ya no tiene la partida: se ha acabado (o el panel ha dejado
    // de buscarla). Si lo que falla es el puente o la red, no se sabe y el overlay sigue en la partida
    cerrarPartida();
  }
  return antes !== JSON.stringify([estado.vista, estado.final]);
}

function cerrarPartida() {
  if (fotoViva) ponerFinal(fotoFinal(fotoViva, estado, estado.final));
  estado.vista.enPartida = false;
  fotoViva = null;
}

// Las alineaciones del fantasy se cierran solas cuando empieza el draft o la partida (si el panel lo tiene así)
let cerrando = false;
async function cerrarAlineacionesAlEmpezar() {
  const clave = clavePartida(estado);
  if (cerrando || !estado.jornadaAuto.cerrar || estado.jornadaAuto.cerradaPara === clave) return;
  estado.jornadaAuto.cerradaPara = clave;
  if (alineacionesCerradas()) return;
  cerrando = true;
  try { await cerrarAlineaciones(true); console.log('Alineaciones del fantasy cerradas: ha empezado la jornada'); emitir(); }
  catch (e) { console.error('No se pudieron cerrar las alineaciones:', e.message); }
  cerrando = false;
}

// Al completarse el draft, el puente se pone a buscar la partida (si el panel lo tiene así)
function buscarSiAcabaElDraft(completoAntes) {
  if (!completoAntes && draftCompleto(estado.draft) && estado.buscarPartida.alAcabarDraft) estado.buscarPartida.activa = true;
}

// Grafismo del panel encima de la partida; se quita solo pasados los segundos pedidos (0: hasta que se quite)
let idGrafico = 0, temporizadorGrafico = null;
function ponerGrafico(tipo, segundos, extra = {}) {
  clearTimeout(temporizadorGrafico);
  estado.grafico = tipo ? { tipo, id: ++idGrafico, ...extra } : null;
  if (!tipo || !segundos) return;
  const id = idGrafico;
  temporizadorGrafico = setTimeout(() => { if (estado.grafico?.id === id) { estado.grafico = null; emitir(); } }, segundos * 1000);
}

// ---------- avisos de pick/ban con estadísticas ----------
// Los avisos se numeran desde la hora de arranque: tras un reinicio, un overlay que siguiera abierto no confunde
// el primer aviso nuevo con uno que ya enseñó
let idAviso = Math.floor(Date.now() / 1000);
function avisar(tipo, lado, indice, campeon) {
  const eq = estado.equipos[lado];
  const stats = statsCampeon(campeon, { clan: eq.clan, jugador: tipo === 'pick' ? eq.jugadores[indice] : null });
  estado.aviso = { id: ++idAviso, tipo, lado, indice, campeon, rol: tipo === 'pick' ? ROLES[indice] : null,
    jugador: tipo === 'pick' ? eq.jugadores[indice] : null, clan: eq.clan, stats };
}

function detectarNuevos(antes, despues) {
  for (const tipo of ['picks', 'bans']) for (const lado of ['azul', 'rojo']) {
    despues[tipo][lado].forEach((c, i) => {
      if (c && c !== antes[tipo][lado][i]) { avisar(tipo === 'picks' ? 'pick' : 'ban', lado, i, c); cerrarAlineacionesAlEmpezar(); }
    });
  }
}

const draftVacio = () => ({ turno: 0, activo: null, hover: null, tiempo: null, bans: vacio(), picks: vacio() });
// Partida nueva en el panel: draft vacío y el overlay vuelve a decidir solo qué enseña
function partidaNueva() {
  estado.draft = draftVacio();
  estado.aviso = null;
  estado.vista = { forzada: null, enPartida: false };
  estado.final = null;
  numeroDespachado = fotoViva?.numero ?? terminada.numero;
  fotoViva = null;
}

// ---------- DraftCore ----------
let conexion = null;
function conectarDraftCore(enlace) {
  if (conexion) conexion.cerrar();
  const codigo = codigoDeEnlace(enlace);
  estado.fuente = { enlace, codigo, conectado: false, error: codigo ? null : 'Enlace no válido' };
  if (!codigo) return;
  conexion = conectar(codigo, {
    alEstado: e => { Object.assign(estado.fuente, e); emitir(); },
    alDraft: t => {
      const antes = { picks: estado.draft.picks, bans: estado.draft.bans };
      const completoAntes = draftCompleto(estado.draft);
      estado.draft = { ...estado.draft, turno: t.turno, activo: destinoDeSlot(t.slot), hover: t.hover, bans: t.bans, picks: t.picks };
      detectarNuevos(antes, t);
      buscarSiAcabaElDraft(completoAntes);
      emitir();
    },
    alHover: h => { estado.draft.hover = h; emitir(); },
    alTiempo: t => { estado.draft.tiempo = t.segundos; emitir(); },
  });
}

// Sala del realizador que ha apuntado el PC 1 (acción salaRealizador). Solo en memoria: tras un reinicio el PC 1 la
// vuelve a mandar en menos de un minuto
let salaRealizador = null;

// ---------- acciones del panel ----------
async function accion(nombre, d = {}) {
  switch (nombre) {
    case 'config':
      Object.assign(estado.config, d);
      break;
    case 'equipo': {
      const eq = estado.equipos[d.lado];
      if (d.clan) eq.clan = d.clan;
      if (Array.isArray(d.jugadores)) eq.jugadores = d.jugadores.slice(0, 5).map(j => String(j || ''));
      break;
    }
    case 'conectar':
      conectarDraftCore(d.enlace);
      quiereDraftCore = Boolean(estado.fuente.codigo);
      break;
    case 'desconectar':
      quiereDraftCore = false;
      if (conexion) conexion.cerrar();
      conexion = null;
      estado.fuente = { ...estado.fuente, conectado: false, error: null };
      break;
    case 'corregir': {
      // corrección manual de un slot: { tipo: 'picks'|'bans', lado, indice, campeon }
      const lista = estado.draft[d.tipo]?.[d.lado];
      if (!lista) break;
      const antes = lista[d.indice];
      const completoAntes = draftCompleto(estado.draft);
      lista[d.indice] = d.campeon || null;
      if (d.campeon && d.campeon !== antes) { avisar(d.tipo === 'picks' ? 'pick' : 'ban', d.lado, d.indice, d.campeon); cerrarAlineacionesAlEmpezar(); }
      buscarSiAcabaElDraft(completoAntes);
      break;
    }
    case 'invertir': {
      const { azul, rojo } = estado.equipos;
      estado.equipos = { azul: rojo, rojo: azul };
      break;
    }
    case 'ganador': {
      // registra la partida y, en fearless, bloquea sus campeones para la siguiente
      const p = {
        fecha: new Date().toISOString().slice(0, 10),
        jornada: estado.config.jornada, fase: estado.config.fase,
        serie: `${estado.config.jornada} · ${estado.equipos.azul.clan} vs ${estado.equipos.rojo.clan}`,
        partida: estado.config.partida,
        clanAzul: estado.equipos.azul.clan, clanRojo: estado.equipos.rojo.clan,
        ganador: d.lado,
        picks: structuredClone(estado.draft.picks), bans: structuredClone(estado.draft.bans),
        jugadores: { azul: [...estado.equipos.azul.jugadores], rojo: [...estado.equipos.rojo.jugadores] },
      };
      let r;
      try { r = await guardarPartida(p); }
      finally { estado.hoja = estadoHoja(); }
      estado.resultados.push({ partida: p.partida, ganador: d.lado, clan: d.lado === 'azul' ? p.clanAzul : p.clanRojo });
      if (estado.config.formato === 'bo3f') {
        for (const lado of ['azul', 'rojo']) estado.fearless.push(...p.picks[lado].filter(Boolean));
      }
      // La pantalla final: la del marcador si la hay y, si no, la que sale del draft
      estado.final = { ...(estado.final?.clave === clavePartida(estado) ? estado.final : fotoFinalDelDraft(estado)), ganador: d.lado };
      return { ok: true, enHoja: r.enHoja };
    }
    case 'vistaOverlay':
      // El panel fuerza lo que enseña el overlay ('draft', 'postdraft', 'partida', 'final' o 'replay') o lo deja en
      // automático. Forzar la partida también pone al puente a buscarla, haya draft o no
      estado.vista.forzada = VISTAS.includes(d.vista) ? d.vista : null;
      if (estado.vista.forzada === 'partida') { estado.buscarPartida.activa = true; busquedaTocada = true; }
      // REPLAY lo quita todo: si nadie la suelta, vuelve sola a la vista automática (y no se guarda entre reinicios)
      clearTimeout(soltarReplay);
      if (estado.vista.forzada === 'replay') {
        soltarReplay = setTimeout(() => { if (estado.vista.forzada === 'replay') { estado.vista.forzada = null; emitir(); } }, REPLAY_MAX_MS);
        soltarReplay.unref?.();
      }
      break;
    case 'finalQuitar':
      estado.final = null;
      numeroDespachado = fotoViva?.numero ?? terminada.numero;
      if (estado.vista.forzada === 'final') estado.vista.forzada = null;
      break;
    case 'siguiente':
      estado.config.partida += 1;
      partidaNueva();
      break;
    case 'nuevaSerie':
      estado.config.partida = 1;
      estado.fearless = [];
      estado.resultados = [];
      partidaNueva();
      break;
    case 'limpiarDraft':
      partidaNueva();
      break;
    case 'jornadaAuto':
      if (typeof d.cerrar === 'boolean') estado.jornadaAuto.cerrar = d.cerrar;
      if (Array.isArray(d.premios) && d.premios.length === 3) {
        estado.jornadaAuto.premios = d.premios.map(n => Math.max(0, Math.min(20, Math.round(Number(n) || 0))));
      }
      break;
    case 'camaras': {
      const n = Number(d.cantidad);
      if (Number.isInteger(n) && n >= 0 && n <= 4) estado.camaras.cantidad = n;
      if (Array.isArray(d.lista)) estado.camaras.lista = estado.camaras.lista.map((c, i) => {
        const x = d.lista[i] || {};
        return { tipo: String(x.tipo || c.tipo), nombre: String(x.nombre ?? c.nombre).slice(0, 40), detalle: String(x.detalle ?? c.detalle).slice(0, 60) };
      });
      break;
    }
    case 'plantilla':
      await guardarPlantilla(d.clan, d);
      break;
    case 'tier':
      ponerTier(d.tipo, d.id, d.tier || null);
      return { ok: true, tierlist: vistaTierlist() };
    case 'fantasyEstadisticas': {
      // Estadísticas y MVP de la partida que está en el panel; hace falta haber marcado antes quién ganó.
      // Del puente pueden llegar además la primera sangre, los multikills y las torres de cada jugador
      const res = [...estado.resultados].reverse().find(r => r.partida === estado.config.partida);
      if (!res) return { ok: false, error: 'Marca antes quién ha ganado la partida' };
      const { azul, rojo } = estado.equipos;
      const partida = `${estado.config.jornada}: ${azul.clan} vs ${rojo.clan}, partida ${estado.config.partida}`;
      const filas = [];
      for (const lado of ['azul', 'rojo']) {
        const eq = estado.equipos[lado];
        ROLES.forEach((rol, i) => {
          const s = d.filas?.find(x => x.lado === lado && Number(x.indice) === i) || {};
          filas.push({ jornada: estado.config.jornada, fase: estado.config.fase, clan: eq.clan, rol, jugador: eq.jugadores[i] || '',
            id: `${eq.clan}-${rol}`, victoria: res.ganador === lado, k: s.k, d: s.d, a: s.a, mvp: d.mvp === `${lado}-${i}`,
            cs: s.cs, vision: s.vision, dano: s.dano, danoTorres: s.danoTorres, primeraSangre: s.primeraSangre, triples: s.triples, quadras: s.quadras,
            pentas: s.pentas, torres: s.torres, fuente: s.fuente });
        });
      }
      const puntos = await guardarEstadisticas(partida, filas);
      const final = estado.final?.clave === clavePartida(estado) ? estado.final : fotoFinalDelDraft(estado);
      estado.final = completarFinal(final, estado, { filas: d.filas, mvp: d.mvp, puntos });
      return { ok: true, partida, puntos };
    }
    case 'fantasyCerrar':
      await cerrarAlineaciones(Boolean(d.cerrado));
      return { ok: true, gacha: estadoGachaPanel() };
    case 'gachaEstado':
      return { ok: true, gacha: estadoGachaPanel() };
    // Código de directo: sale en el overlay y quien lo canjea en el gachapon se lleva sobres
    case 'codigoCrear': {
      const c = await crearCodigo(d);
      revisarEn(c.caduca - Date.now());   // al caducar se retira del overlay
      return { ok: true, gacha: estadoGachaPanel() };
    }
    case 'codigoCerrar':
      await cerrarCodigo();
      return { ok: true, gacha: estadoGachaPanel() };
    case 'codigoMostrar':
      await mostrarCodigo(d.visible);
      return { ok: true, gacha: estadoGachaPanel() };
    // Códigos de torneo de cada partido (server/torneo.js). Solo van en la respuesta a quien lo pide desde el panel:
    // nunca en el estado que se emite a todos
    case 'torneoEstado':
      return { ok: true, torneo: torneo.estado() };
    case 'torneoVer':
      return { ok: true, codigo: torneo.ver(d.id), torneo: torneo.estado() };
    case 'torneoGenerar': {
      const c = await torneo.generar(d.id, { otraVez: Boolean(d.otraVez) });
      return { ok: true, codigo: { modo: c.modo, codigo: c.codigo, sala: c.sala || null }, torneo: torneo.estado() };
    }
    case 'torneoEntregar': {
      const r = await torneo.entregar(d.id);
      return { ...r, torneo: torneo.estado() };
    }
    case 'torneoResultado': {
      const r = await torneo.resultado(d.id, { otraVez: Boolean(d.otraVez) });
      return { ...r, torneo: torneo.estado() };
    }
    case 'torneoHorario':
      return { ok: true, torneo: await torneo.cambiarHorario(d.id, { fecha: d.fecha || null, hora: d.hora || null, aplazado: Boolean(d.aplazado) }) };
    case 'torneoMesa':
      return { ok: true, torneo: await torneo.resultadoMesa(d.id, { ganador: d.ganador || null, motivo: d.motivo || null }) };
    case 'torneoDrafts':
      return { ok: true, torneo: await torneo.guardarDrafts(d.id, d) };
    case 'torneoPegarDrafts': {
      const r = await torneo.pegarDrafts(d.texto);
      return { ok: r.hechos.length > 0 || !r.errores.length, error: r.errores.join(' · ') || null, ...r };
    }
    case 'torneoPegarCodigos': {
      const r = await torneo.pegarCodigos(d.texto);
      return { ok: r.hechos.length > 0 || !r.errores.length, error: r.errores.join(' · ') || null, ...r };
    }
    case 'torneoOlvidar':
      return { ok: true, torneo: await torneo.olvidar(d.id) };
    // Jornada del fantasy: su clasificación y, al terminarla, los sobres de los tres primeros
    case 'jornadaEstado':
      return { ok: true, ...estadoJornadas(d.jornada) };
    case 'jornadaTerminar': {
      const r = await terminarJornada(d.jornada, estado.jornadaAuto.premios);
      return { ok: true, ...r, gacha: estadoGachaPanel() };
    }
    case 'twitchCanal': {
      if (!twitchActivo()) return { ok: false, error: 'Falta configurar la app de Twitch en Render (TWITCH_CLIENT_ID, TWITCH_CLIENT_SECRET y SESION_SECRETO)' };
      return { ok: true, url: `/auth/canal?t=${encodeURIComponent(firmar({ canal: true }, 300))}` };
    }
    case 'gachaCoste':
      await cambiarCoste(d.coste);
      return { ok: true, gacha: estadoGachaPanel() };
    case 'gachaSondear':
      await Promise.all([sondear(), recogerCanjesKick()]);
      return { ok: true, gacha: estadoGachaPanel() };
    // Puntos del canal de Kick: la recompensa «Omamori»
    case 'kickCanal': {
      if (!kickActivo()) return { ok: false, error: 'Falta configurar la app de Kick en Render (KICK_CLIENT_ID, KICK_CLIENT_SECRET y SESION_SECRETO)' };
      return { ok: true, url: `/auth/kick/canal?t=${encodeURIComponent(firmar({ canalKick: true }, 300))}` };
    }
    case 'kickCoste':
      await cambiarCosteKick(d.coste);
      return { ok: true, gacha: estadoGachaPanel() };
    // Avisos de Kick: volver a suscribirse a los que falten y una alerta de prueba para colocar la fuente de OBS
    case 'kickAvisos':
      await asegurarSuscripciones();
      return { ok: true, gacha: estadoGachaPanel() };
    case 'kickAlertaPrueba':
      return { ok: true, alerta: alertaDePrueba(d.tipo) };
    // La cuenta de Kick aparte para el bot (opcional): conectarla o quitarla (entonces escribe la cuenta del canal)
    case 'kickBot': {
      if (!kickActivo()) return { ok: false, error: 'Falta configurar la app de Kick en Render' };
      return { ok: true, url: `/auth/kick/bot?t=${encodeURIComponent(firmar({ botKick: true }, 300))}` };
    }
    case 'kickBotQuitar':
      await quitarBotKick();
      return { ok: true, gacha: estadoGachaPanel() };
    case 'gachaRegalar': {
      const cantidad = Math.round(Number(d.cantidad));
      if (!Number.isInteger(cantidad) || cantidad < 1 || cantidad > 20) return { ok: false, error: 'La cantidad tiene que estar entre 1 y 20 sobres' };
      let u = buscarUsuario(d.usuario);
      if (!u && twitchActivo()) {
        const t = await usuarioPorNombre(d.usuario).catch(() => null);
        if (t) u = { id: t.id, nombre: t.display_name };
      }
      if (!u) return { ok: false, error: `No encuentro a «${d.usuario}»: tiene que haber entrado ya en el gachapon${twitchActivo() ? ' o existir en Twitch' : ''}` };
      await darSobres({ id: u.id, nombre: u.nombre }, cantidad, 'regalo', d.motivo || 'Regalo del staff');
      return { ok: true, nombre: u.nombre, gacha: estadoGachaPanel() };
    }
    case 'sortear': {
      if (calendarioActual()) return { ok: false, error: YA_SORTEADO };
      const cal = await sortearCalendario(d.participantes || [], d.semilla);
      return { ok: true, semilla: cal.semilla };
    }
    // Sorteo en directo: empezar (con los clanes de la temporada), sacar una bola, dejarlas salir solas y cancelar
    case 'sorteoIniciar': {
      if (!d.ensayo && calendarioActual()) return { ok: false, error: YA_SORTEADO };
      const r = sorteo.iniciar({ participantes: TEMPORADA.clanes, semilla: d.semilla, ensayo: Boolean(d.ensayo) });
      return { ok: true, ...r };
    }
    case 'sorteoBola':
      await sorteo.siguiente();
      return { ok: true };
    case 'sorteoAuto': {
      const segundos = Math.max(5, Math.min(30, Math.round(Number(d.segundos) || 8)));
      sorteo.automatico(d.activo ? segundos * 1000 : 0);
      return { ok: true };
    }
    case 'sorteoCancelar':
      sorteo.cancelar();
      return { ok: true };
    case 'probarHoja':
      await cargar().catch(() => {});
      estado.hoja = estadoHoja();
      return { ok: estado.hoja.ok, error: estado.hoja.ok ? null : (estado.hoja.error || 'Google Sheets no está configurado') };
    case 'limpiarAviso':
      estado.aviso = null;
      break;
    case 'partidaPrueba':
      if (d.activa) {
        empezarPrueba({ picks: estado.draft.picks, jugadores: { azul: estado.equipos.azul.jugadores, rojo: estado.equipos.rojo.jugadores } }, emitirPartida);
      } else {
        // Al pararla queda su pantalla final, para verla en el overlay
        if (fotoViva?.prueba) cerrarPartida();
        pararPrueba();
        emitirPartida();
      }
      return { ok: true, prueba: enPrueba() };
    case 'partidaVisible':
      estado.partidaVisible = Boolean(d.visible);
      break;
    case 'buscarPartida':
      estado.buscarPartida.activa = Boolean(d.activa);
      busquedaTocada = true;
      break;
    case 'buscarAlAcabarDraft':
      estado.buscarPartida.alAcabarDraft = Boolean(d.activa);
      break;
    case 'grafico': {
      const tipo = ['lineas', 'ficha', 'oro'].includes(d.tipo) ? d.tipo : null;
      // La ficha lleva de quién es: el lado y el puesto (0-4) del enfrentamiento
      const extra = tipo === 'ficha' ? { lado: ['azul', 'rojo'].includes(d.lado) ? d.lado : null, indice: Number(d.indice) } : {};
      if (tipo === 'ficha' && (!extra.lado || !(extra.indice >= 0 && extra.indice <= 4))) return { ok: false, error: 'Elige el clan y el jugador de la ficha' };
      ponerGrafico(tipo, Math.min(300, Math.max(0, Math.round(Number(d.segundos) || 0))), extra);
      break;
    }
    case 'avisosPropios':
      estado.avisosPropios = Boolean(d.activos);
      break;
    case 'ingame': {
      // Desde el 08/11 solo hay un estilo del marcador (el A de Gokudō): el campo se queda por compatibilidad
      if (d.estilo === 'a') estado.ingame.estilo = 'a';
      for (const k of ['puntosFantasy', 'resumenPelea', 'oroIngresos']) if (typeof d[k] === 'boolean') estado.ingame[k] = d[k];
      // Las cámaras de los casters en partida llegan con lo que cambie (activarlas, o su nombre y su detalle). Lo que no
      // llega (un {} en su sitio) se queda como estaba: lo mezcla camaraLineas (estado-guardado.js)
      if (Array.isArray(d.camaras)) estado.ingame.camaras = estado.ingame.camaras.map((c, i) => camaraLineas(d.camaras[i], c));
      ajustarIngame(estado.ingame);
      emitirPartida();  // el oro cambia al momento si se toca el interruptor de los ingresos
      break;
    }
    // Dragones, heraldo y Barón marcados a mano (el cliente no se los da a los espectadores)
    case 'marcarObjetivo':
      if (!marcarObjetivo(d)) return { ok: false, error: 'Objetivo no válido' };
      emitirPartida();
      break;
    // El PC 1 del realizador, que va 2 minutos por delante de la emisión: los saltos de CS y los objetivos con su
    // minuto (server/adelanto.js). El marcador los usa cuando el PC 2 llega a ese momento
    case 'adelanto':
      if (!recibirAdelanto(d)) return { ok: false, error: 'Datos adelantados no válidos' };
      return { ok: true };
    // Sala del realizador (11/11): el PC 1 la apunta aquí y el PC 2 la recoge, así los dos se encuentran aunque al
    // instalar se escribiera la contraseña distinta en cada uno. Solo con la contraseña del panel (como toda acción)
    // y fuera del estado que se reparte a todos: nunca llega a los overlays ni a los espectadores
    case 'salaRealizador':
      if (d.sala !== undefined && d.sala !== null) {
        if (!/^[0-9a-f]{64}$/.test(String(d.sala))) return { ok: false, error: 'Sala no válida' };
        salaRealizador = { sala: String(d.sala), hora: Date.now() };
      }
      return { ok: true, sala: salaRealizador?.sala || null };
    case 'deshacerObjetivo':
      if (!deshacerMarca()) return { ok: false, error: 'No hay ninguna marca que deshacer' };
      emitirPartida();
      break;
    case 'partidaOlvidar':
      pararPrueba();
      fotoViva = null;
      estado.vista.enPartida = false;
      emitirPartida(olvidarPartida());
      break;
    default:
      return { ok: false, error: `Acción desconocida: ${nombre}` };
  }
  return { ok: true };
}

// ---------- gachapon y sesiones (Discord; Twitch, para los puntos del canal: se vincula a la cuenta) ----------
const EN_RENDER = Boolean(process.env.RENDER);
const loginActivo = () => loginDiscordActivo() || !EN_RENDER; // en local se puede entrar sin Discord para probar
const origen = req => `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host}`;
const usuarioDeSesion = req => verificar(leerCookies(req).tk_sesion);
// A dónde volver tras entrar: solo rutas de esta web. «//sitio.com» y «/\sitio.com» los toman los navegadores por otro sitio
const volverSeguro = v => (/^\/(?![/\\])/.test(v || '') ? v : '/gachapon/');

function estadoGachaPanel() {
  return { login: loginDiscordActivo(), canal: { ...estadoCanal(), chatTexto: textoChatTwitch(estadoCanal(), chatTwitch.estado(), preguntasChat.activo()) },
    contexto: contextoBots.estado(), chatIA: preguntasChat.estado(), kick: { ...estadoCanalKick(), activo: kickActivo(), bot: estadoBotKick() }, resumen: resumenGacha(), probabilidades: probabilidades(), reparto: reparto(), cerrado: infoFantasy(null).cerrado,
    codigo: estadoCodigo(), jornadas: estadoJornadas(), publicarDiscord: discordActivo('clasificacion'), temporada: estadoTemporada(),
    cronicas: { ...estadoCronicas(), discord: resultadosDiscordActivo() } };
}

function infoGacha(u) {
  const c = estadoCanal(), k = estadoCanalKick(), cat = catalogo(), temporada = estadoTemporada();
  return {
    activo: loginActivo(), discord: loginDiscordActivo(), twitch: twitchActivo(), canal: CANAL,
    cartasPorSobre: CARTAS_POR_SOBRE, sobresIniciales: SOBRES_INICIALES, repetidasPorSobre: REPETIDAS_POR_SOBRE, pesos: PESOS,
    probabilidades: probabilidades(cat), reparto: reparto(), probabilidadLegacy: PROBABILIDAD_LEGACY,
    // Garantía, tiradas de una vez, fusión por tiers y conmemorativa (las reglas; la racha de cada uno va en usuario.garantia)
    garantia: { umbralA: GARANTIA_A, umbralS: GARANTIA_S }, maximoTiradas: MAXIMO_TIRADAS,
    repetidasPorMejora: REPETIDAS_POR_MEJORA, tierSiguiente: TIER_SIGUIENTE, cartasConmemorativa: CARTAS_CONMEMORATIVA,
    // Sin cartas de Jugador los sobres no se abren; y la temporada, con la fecha en que empezaron todos de cero
    sobresListos: sobresListos(cat), temporada: { numero: temporada.numero, estreno: temporada.estreno?.fecha || null },
    catalogo: cat.map(({ peso, ...carta }) => carta),
    publicarDiscord: discordActivo('coleccion'),
    reversos: reversosCartas(),
    recompensa: c.conectado && c.recompensa ? { titulo: c.titulo, coste: c.coste } : null,
    canalKick: CANAL_KICK,
    recompensaKick: k.conectado && k.recompensa ? { titulo: k.titulo, coste: k.coste } : null,
    usuario: u ? { nombre: u.nombre, avatar: u.avatar || null, ...estadoUsuario(u.id) } : null,
  };
}

function leerCuerpo(req, limite = 1e5) {
  return new Promise((ok, mal) => {
    let s = '';
    req.on('data', d => { s += d; if (s.length > limite) { mal(new Error('Petición demasiado grande')); req.destroy(); } });
    req.on('end', () => { try { ok(JSON.parse(s || '{}')); } catch { mal(new Error('Petición no válida')); } });
    req.on('error', mal);
  });
}

function json(res, datos, codigo = 200) {
  res.writeHead(codigo, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(datos));
  return true;
}

function redirigir(res, destino) {
  res.writeHead(302, { Location: destino });
  res.end();
  return true;
}

const escaparHTML = t => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Página mínima para contar el resultado de conectar el canal o de entrar; el enlace de salida es el panel salvo que se diga otro
// ---------- Crónicas ----------
// Los enfrentamientos de la última jornada con partidas (en la liguilla, sus tres), con su ganador y la crónica
// que haya mandado el realizador. Sin partidas, cuándo es la primera
function ultimoDiaDePartidas() {
  const ps = todas().filter(p => p.clanAzul && p.clanRojo);
  const hoy = new Date().toISOString().slice(0, 10);
  const proxima = formatoTemporada().liguilla.find(j => j.fecha >= hoy) || null;
  if (!ps.length) return { dia: null, jornada: null, enfrentamientos: [], proxima };
  // La última jornada con partidas, aunque sus partidos se jueguen en días distintos (la 1 se jugó el 15 y el 16/11):
  // sus enfrentamientos, del primero al último. Sin jornada apuntada, los del último día
  const ultima = [...ps].sort((x, y) => String(x.fecha).localeCompare(String(y.fecha))).at(-1);
  const delDia = ultima.jornada ? ps.filter(p => p.jornada === ultima.jornada) : ps.filter(p => p.fecha === ultima.fecha);
  delDia.sort((x, y) => String(x.fecha).localeCompare(String(y.fecha)) || (x.partida || 0) - (y.partida || 0));
  const dia = delDia[0].fecha;
  return {
    dia, jornada: ultima.jornada || null, proxima,
    enfrentamientos: delDia.map(p => {
      const c = cronicaDe(p.clanAzul, p.clanRojo, p.fecha);
      return { azul: p.clanAzul, rojo: p.clanRojo, ganador: p.ganador === 'azul' ? p.clanAzul : p.clanRojo, partida: p.partida,
        titulo: c?.titulo || '', texto: c?.texto || '', resumen: c?.resumen || '' };
    }),
  };
}

// Familia por su id (SARU) o por su nombre (Tsuki, tsuki, Ryujin…)
const sinTildes = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const idDeFamilia = t => CLANES.find(c => c.id === String(t || '').toUpperCase() || sinTildes(c.nombre) === sinTildes(t))?.id || null;
const nombreFamilia = id => CLANES.find(c => c.id === id)?.nombre || id;

// La contraseña del panel en el cuerpo ({ clave }), con freno: quien falla muchas seguidas desde la misma dirección espera
// ---------- La contraseña del panel (EGM 22/11, B1 y M5) ----------
// La dirección de quien pide: X-Forwarded-For solo se cree si quien conecta es el proxy (Caddy, en la red de docker o
// en la misma máquina). Desde la red de casa o desde fuera, cada uno cuenta con su dirección de verdad
const DE_CONFIANZA = /^(::ffff:)?(127\.|10\.|172\.(1[6-9]|2\d|3[01])\.)|^::1$/;
export function ipDe(req) {
  const directa = String(req.socket?.remoteAddress || '');
  const reenviada = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  return DE_CONFIANZA.test(directa) && reenviada ? reenviada : directa;
}
// La contraseña buena: solo un texto, comparado en tiempo constante (con la huella, para que midan lo mismo)
const huellaClave = t => crypto.createHash('sha256').update(String(t)).digest();
export function claveBuena(dada) {
  return typeof dada === 'string' && dada.length > 0 && crypto.timingSafeEqual(huellaClave(dada), huellaClave(CLAVE));
}
// Freno: quien falla muchas seguidas desde la misma dirección espera. Vale para todas las entradas con contraseña
// (/api/clave, las alertas de Twitch, /api/partida y las acciones de /ws), con un contador por dirección
function frenada(ip) {
  const ahora = Date.now(), f = fallosClave.get(ip);
  // Las direcciones que fallaron una vez y no volvieron se quedaban para siempre: de vez en cuando se barren las pasadas
  if (fallosClave.size > 500) for (const [k, v] of fallosClave) if (ahora - v.desde > FRENO_CLAVE.ventana) fallosClave.delete(k);
  if (f && ahora - f.desde > FRENO_CLAVE.ventana) fallosClave.delete(ip);
  return (fallosClave.get(ip)?.n || 0) >= FRENO_CLAVE.fallos;
}
function apuntarIntento(ip, buena) {
  if (buena) { fallosClave.delete(ip); return; }
  const g = fallosClave.get(ip) || { n: 0, desde: Date.now() };
  g.n++;
  fallosClave.set(ip, g);
}
function comprobarClave(ip, dada) {
  if (frenada(ip)) return { ok: false, error: 'Demasiados intentos', codigo: 429 };
  const buena = claveBuena(dada);
  apuntarIntento(ip, buena);
  return buena ? { ok: true } : { ok: false, error: 'Contraseña incorrecta', codigo: 401 };
}
// La contraseña en el cuerpo ({ clave }). Un cuerpo que no es un objeto (null, un número…) es una contraseña mala, no
// un error: antes, «null» tumbaba la web
async function claveConFreno(req) {
  const ip = ipDe(req);
  if (frenada(ip)) return { ok: false, error: 'Demasiados intentos', codigo: 429 };
  let cuerpo;
  try { cuerpo = await leerCuerpo(req, 2000); } catch (e) { return { ok: false, error: e.message, codigo: 400 }; }
  return comprobarClave(ip, cuerpo && typeof cuerpo === 'object' ? cuerpo.clave : undefined);
}

// La URL de las alertas de Twitch, solo si es una dirección https de Twitch (lo que da «Copiar URL de origen del navegador»)
function urlAlertasTwitch(entorno = process.env) {
  const v = String(entorno.TWITCH_ALERTAS_URL || '').trim();
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && /(^|\.)twitch\.tv$/i.test(u.hostname) ? u.href : null;
  } catch { return null; }
}

// POST /api/cronicas/partida, con Authorization: Bearer CRONICAS_CLAVE.
// Cuerpo: { texto, resumen, titulo?, azul?, rojo?, discord? }. Sin las familias, es la última partida guardada. Con
// discord: false se guarda y sale en la portada, pero no se publica en #resultados
async function recibirCronica(req, res) {
  const clave = claveRealizador();
  if (!clave) return json(res, { ok: false, error: 'Falta CRONICAS_CLAVE en Render' }, 503);
  const dada = Buffer.from(String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
  const buena = Buffer.from(clave);
  if (dada.length !== buena.length || !crypto.timingSafeEqual(dada, buena)) return json(res, { ok: false, error: 'Clave incorrecta' }, 401);
  let d;
  try { d = await leerCuerpo(req, 3 * MAXIMO_TEXTO); } catch (e) { return json(res, { ok: false, error: e.message }, 400); }
  const texto = String(d.texto || '').trim(), resumen = String(d.resumen || '').trim(), titulo = String(d.titulo || '').trim().slice(0, 200);
  if (!texto && !resumen) return json(res, { ok: false, error: 'Falta el texto o el resumen de la partida' }, 400);
  if (texto.length > MAXIMO_TEXTO || resumen.length > MAXIMO_TEXTO) return json(res, { ok: false, error: `Como mucho ${MAXIMO_TEXTO} letras` }, 413);
  const [a, r] = [idDeFamilia(d.azul), idDeFamilia(d.rojo)];
  const ps = todas().filter(p => p.clanAzul && p.clanRojo);
  const p = a && r ? ps.filter(x => (x.clanAzul === a && x.clanRojo === r) || (x.clanAzul === r && x.clanRojo === a)).at(-1) : ps.at(-1);
  if (!p) return json(res, { ok: false, error: a && r ? 'No hay ninguna partida guardada de esas dos familias' : 'No hay ninguna partida guardada todavía' }, 409);
  const ganador = p.ganador === 'azul' ? p.clanAzul : p.clanRojo;
  const enfrentamiento = `${nombreFamilia(p.clanAzul)} contra ${nombreFamilia(p.clanRojo)}: gana ${nombreFamilia(ganador)}`;
  const web = origen(req), familia = CLANES.find(c => c.id === ganador);
  // Se contesta enseguida; se guarda y se publica en #resultados después
  publicarCronica({ azul: p.clanAzul, rojo: p.clanRojo, titulo, texto, resumen }, d.discord === false ? null : () => cronicaEnDiscord({
    enfrentamiento, titulo, texto, resumen, jornada: p.jornada || '', color: familia?.color, logo: `${web}/logos/${ganador}.png`, enlace: `${web}/#liga`,
  })).catch(e => console.error('Crónicas:', e.message));
  return json(res, { ok: true, partida: { azul: p.clanAzul, rojo: p.clanRojo, ganador, jornada: p.jornada || null } }, 202);
}

function paginaAviso(res, titulo, texto, codigo = 200, enlace = ['/panel/', 'Volver al panel']) {
  res.writeHead(codigo, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${titulo}</title>
<link rel="stylesheet" href="/marca.css"><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:var(--sumi);color:var(--washi);font-family:var(--gothic);padding:24px">
<main style="max-width:32em"><h1 style="font-family:var(--mincho);font-weight:800">${titulo}</h1><p style="color:var(--hai);font-size:18px">${texto}</p><p><a href="${enlace[0]}" style="color:var(--washi)">${enlace[1]}</a></p></main></body></html>`);
  return true;
}
const aGachapon = ['/gachapon/', 'Volver al gachapon'];

async function rutasSesion(req, res, url) {
  const p = url.pathname;

  // ---------- Discord: el inicio de sesión de los espectadores ----------
  if (p === '/auth/discord') {
    if (!loginActivo()) return paginaAviso(res, 'Muy pronto', 'El inicio de sesión con Discord aún no está configurado.', 503, aGachapon);
    if (!loginDiscordActivo()) return redirigir(res, '/auth/prueba');
    const state = crypto.randomBytes(16).toString('hex');
    ponerCookie(res, 'tk_oauth', firmar({ state, tipo: 'login', volver: volverSeguro(url.searchParams.get('volver')) }, 600), 600, req);
    return redirigir(res, urlAutorizarDiscord({ redirect: `${origen(req)}/auth/discord/callback`, state }));
  }

  if (p === '/auth/discord/callback') {
    const guardado = verificar(leerCookies(req).tk_oauth);
    ponerCookie(res, 'tk_oauth', '', 0, req);
    if (!loginDiscordActivo() || !guardado || guardado.state !== url.searchParams.get('state')) {
      return paginaAviso(res, 'No se pudo entrar', 'La petición a Discord caducó o no es válida. Vuelve a intentarlo.', 400, aGachapon);
    }
    if (url.searchParams.get('error')) return redirigir(res, volverSeguro(guardado.volver));   // pulsó «Cancelar»
    let sesion;
    try {
      sesion = await sesionDeDiscord(url.searchParams.get('code'), `${origen(req)}/auth/discord/callback`);
    } catch (e) {
      console.error('Inicio de sesión con Discord:', e.message);
      return paginaAviso(res, 'No se pudo entrar', `Discord no ha aceptado el inicio de sesión (${escaparHTML(e.message)}). Vuelve a intentarlo.`, 502, aGachapon);
    }
    try {
      await darAlta(sesion);
    } catch (e) {
      console.error('Alta en el gachapon:', e.message);
      return paginaAviso(res, 'No se pudo entrar', 'No se ha podido guardar tu cuenta ahora mismo. Vuelve a intentarlo en un momento.', 500, aGachapon);
    }
    ponerCookie(res, 'tk_sesion', firmar(sesion, 30 * 86400), 30 * 86400, req);
    return redirigir(res, volverSeguro(guardado.volver));
  }

  // ---------- Twitch: solo si se configura la app. Sirve para los puntos del canal ----------
  // Con el inicio de sesión de Discord activo, Twitch no es otra forma de entrar (serían dos colecciones por persona):
  // cada uno vincula su Twitch a su cuenta y los sobres de sus canjes le llegan a ella
  if (p === '/auth/twitch/vincular') {
    if (!twitchActivo()) return paginaAviso(res, 'No disponible', 'Los puntos del canal de Twitch todavía no están conectados.', 503, aGachapon);
    if (!usuarioDeSesion(req)) return redirigir(res, '/gachapon/');
    const state = crypto.randomBytes(16).toString('hex');
    ponerCookie(res, 'tk_oauth', firmar({ state, tipo: 'vincular' }, 600), 600, req);
    return redirigir(res, urlAutorizar({ redirect: `${origen(req)}/auth/twitch/callback`, state, confirmar: true }));
  }

  if (p === '/auth/twitch') {
    if (!twitchActivo()) return paginaAviso(res, 'No disponible', 'El inicio de sesión con Twitch no está activo. Entra con Discord.', 503, aGachapon);
    if (loginDiscordActivo()) return redirigir(res, usuarioDeSesion(req) ? '/auth/twitch/vincular' : '/auth/discord?volver=/gachapon/');
    const state = crypto.randomBytes(16).toString('hex');
    ponerCookie(res, 'tk_oauth', firmar({ state, tipo: 'login', volver: volverSeguro(url.searchParams.get('volver')) }, 600), 600, req);
    return redirigir(res, urlAutorizar({ redirect: `${origen(req)}/auth/twitch/callback`, state }));
  }

  if (p === '/auth/canal') {
    if (!verificar(url.searchParams.get('t'))?.canal) return paginaAviso(res, 'Enlace caducado', 'Vuelve a pulsar «Conectar el canal de Twitch» en el panel.', 403);
    const state = crypto.randomBytes(16).toString('hex');
    ponerCookie(res, 'tk_oauth', firmar({ state, tipo: 'canal' }, 600), 600, req);
    return redirigir(res, urlAutorizar({ redirect: `${origen(req)}/auth/twitch/callback`, state, scope: SCOPE_CANAL }));
  }

  if (p === '/auth/twitch/callback') {
    const guardado = verificar(leerCookies(req).tk_oauth);
    ponerCookie(res, 'tk_oauth', '', 0, req);
    if (!guardado || guardado.state !== url.searchParams.get('state')) return paginaAviso(res, 'No se pudo entrar', 'La petición a Twitch caducó o no es válida. Vuelve a intentarlo.', 400);
    if (url.searchParams.get('error')) return redirigir(res, guardado.tipo === 'canal' ? '/panel/' : guardado.volver || '/gachapon/');
    try {
      const t = await canjearCodigo(url.searchParams.get('code'), `${origen(req)}/auth/twitch/callback`);
      const u = await usuarioDeToken(t.access_token);
      if (guardado.tipo === 'canal') {
        await conectarCanal(t, u);
        const c = estadoCanal();
        return paginaAviso(res, 'Canal conectado', c.error ? `El canal ${u.display_name} está conectado, pero: ${c.error}` : `La recompensa «${c.titulo}» ya está en el canal de ${u.display_name}, a ${c.coste} puntos. Ya puedes cerrar esta pestaña.`);
      }
      if (guardado.tipo === 'vincular') {
        const yo = usuarioDeSesion(req);
        if (!yo) return paginaAviso(res, 'No se pudo vincular', 'Tu sesión del gachapon ha caducado: entra otra vez y vuelve a vincular tu Twitch.', 401, aGachapon);
        await vincularTwitch(yo, u);
        sondear();   // por si ya tenía canjes esperando
        return redirigir(res, '/gachapon/');
      }
      const sesion = { id: u.id, nombre: u.display_name, avatar: u.profile_image_url };
      await darAlta(sesion);
      ponerCookie(res, 'tk_sesion', firmar(sesion, 30 * 86400), 30 * 86400, req);
      return redirigir(res, guardado.volver || '/gachapon/');
    } catch (e) {
      console.error(e);
      return paginaAviso(res, 'No se pudo entrar', e.message, 500);
    }
  }

  // ---------- Kick: solo si se configura la app. Sirve para los puntos del canal (la recompensa «Omamori») ----------
  // No es otra forma de entrar: cada uno vincula su Kick a su cuenta de Discord y los sobres de sus canjes le llegan a
  // ella. Kick pide PKCE: el verificador va cifrado en la cookie de esa autorización, con su state
  const aKick = (req, res, tipo, scope) => {
    const state = crypto.randomBytes(16).toString('hex'), { verificador, reto } = pkce();
    ponerCookie(res, 'tk_oauth_kick', firmar({ state, tipo, v: cifrar(verificador) }, 600), 600, req);
    return redirigir(res, urlAutorizarKick({ redirect: `${origen(req)}/auth/kick/callback`, state, scope, reto }));
  };
  if (p === '/auth/kick/vincular') {
    if (!kickActivo()) return paginaAviso(res, 'No disponible', 'Los puntos del canal de Kick todavía no están conectados.', 503, aGachapon);
    if (!usuarioDeSesion(req)) return redirigir(res, '/auth/discord?volver=/gachapon/');
    return aKick(req, res, 'vincular', 'user:read');
  }

  if (p === '/auth/kick/canal') {
    if (!kickActivo()) return paginaAviso(res, 'No disponible', 'Falta configurar la app de Kick en Render.', 503);
    if (!verificar(url.searchParams.get('t'))?.canalKick) return paginaAviso(res, 'Enlace caducado', 'Vuelve a pulsar «Conectar el canal de Kick» en el panel.', 403);
    return aKick(req, res, 'canal', SCOPE_CANAL_KICK);
  }

  if (p === '/auth/kick/bot') {
    if (!kickActivo()) return paginaAviso(res, 'No disponible', 'Falta configurar la app de Kick en Render.', 503);
    if (!verificar(url.searchParams.get('t'))?.botKick) return paginaAviso(res, 'Enlace caducado', 'Vuelve a pulsar «Conectar la cuenta del bot» en el panel.', 403);
    return aKick(req, res, 'bot', SCOPE_BOT_KICK);
  }

  if (p === '/auth/kick/callback') {
    const guardado = verificar(leerCookies(req).tk_oauth_kick);
    ponerCookie(res, 'tk_oauth_kick', '', 0, req);
    if (!guardado || guardado.state !== url.searchParams.get('state')) return paginaAviso(res, 'No se pudo entrar', 'La petición a Kick caducó o no es válida. Vuelve a intentarlo.', 400, ['canal', 'bot'].includes(guardado?.tipo) ? undefined : aGachapon);
    if (url.searchParams.get('error') || !url.searchParams.get('code')) return redirigir(res, ['canal', 'bot'].includes(guardado.tipo) ? '/panel/' : '/gachapon/');
    try {
      const t = await canjearCodigoKick(url.searchParams.get('code'), `${origen(req)}/auth/kick/callback`, descifrar(guardado.v));
      const u = await usuarioDeKick(t.access_token);
      if (!u?.user_id) throw new Error('Kick no ha dicho de quién es la cuenta');
      if (guardado.tipo === 'canal') {
        await conectarCanalKick(t, u);
        const c = estadoCanalKick();
        return paginaAviso(res, 'Canal de Kick conectado', c.error ? `El canal ${escaparHTML(u.name)} está conectado, pero: ${escaparHTML(c.error)}`
          : `La recompensa «${c.titulo}» ya está en el canal de Kick de ${escaparHTML(u.name)}, a ${c.coste} puntos. Ya puedes cerrar esta pestaña.`);
      }
      if (guardado.tipo === 'bot') {
        await conectarBotKick(t, u);
        return paginaAviso(res, 'Cuenta del bot conectada', `Desde ahora el bot de Gokudō escribe en el chat de kick.com/${CANAL_KICK} como ${escaparHTML(u.name)}. Ya puedes cerrar esta pestaña.`);
      }
      const yo = usuarioDeSesion(req);
      if (!yo) return paginaAviso(res, 'No se pudo vincular', 'Tu sesión del gachapon ha caducado: entra otra vez y vuelve a vincular tu Kick.', 401, aGachapon);
      await vincularKick(yo, { id: u.user_id, login: u.name });
      return redirigir(res, '/gachapon/');
    } catch (e) {
      console.error(e);
      return paginaAviso(res, 'No se pudo conectar con Kick', escaparHTML(e.message), 500, ['canal', 'bot'].includes(guardado.tipo) ? undefined : aGachapon);
    }
  }

  // Solo en local: entrar sin Twitch para probar el gachapon
  if (p === '/auth/prueba' && !EN_RENDER) {
    const nombre = (url.searchParams.get('nombre') || 'Probador').slice(0, 25);
    const sesion = { id: `prueba-${nombre.toLowerCase()}`, nombre, avatar: null };
    await darAlta(sesion);
    ponerCookie(res, 'tk_sesion', firmar(sesion, 86400), 86400, req);
    return redirigir(res, '/gachapon/');
  }

  if (p === '/auth/salir' && req.method === 'POST') {
    ponerCookie(res, 'tk_sesion', '', 0, req);
    return json(res, { ok: true });
  }

  if (p === '/api/gacha') {
    const u = usuarioDeSesion(req);
    if (u) sondearSiHaceFalta();   // Twitch; Kick avisa solo (server/kick-bot.js)
    return json(res, infoGacha(u));
  }

  if (p === '/api/gacha/abrir' && req.method === 'POST') {
    const u = usuarioDeSesion(req);
    if (!u) return json(res, { ok: false, error: 'Entra con tu cuenta de Discord para abrir sobres' }, 401);
    try {
      const sobre = await abrirSobre(u);
      return json(res, { ok: true, sobre, usuario: { nombre: u.nombre, avatar: u.avatar || null, ...estadoUsuario(u.id) } });
    } catch (e) {
      return json(res, { ok: false, error: e.message }, 400);
    }
  }

  const estadoDe = u => ({ nombre: u.nombre, avatar: u.avatar || null, ...estadoUsuario(u.id) });

  // Tiradas: abrir uno, varios o todos los sobres de una vez (server/gacha.js, abrirSobres). Cuerpo: { cuantas: 1 | 5 | 'todos' }
  if (p === '/api/gacha/tirar' && req.method === 'POST') {
    const u = usuarioDeSesion(req);
    if (!u) return json(res, { ok: false, error: 'Entra con tu cuenta de Discord para tirar' }, 401);
    try {
      const { cuantas = 1 } = await leerCuerpo(req);
      const tiradas = await abrirSobres(u, cuantas);
      return json(res, { ok: true, tiradas, usuario: estadoDe(u) });
    } catch (e) {
      return json(res, { ok: false, error: e.message }, 400);
    }
  }

  // Código de directo: el que sale en el overlay durante el directo
  if (p === '/api/gacha/canjear' && req.method === 'POST') {
    const u = usuarioDeSesion(req);
    if (!u) return json(res, { ok: false, error: 'Entra con tu cuenta de Discord para canjear el código' }, 401);
    try {
      const { codigo } = await leerCuerpo(req);
      const r = await canjearCodigoDirecto(u, codigo);
      emitir();   // si el código se ha agotado, se retira del overlay
      return json(res, { ok: true, sobres: r.sobres, usuario: estadoDe(u) });
    } catch (e) {
      return json(res, { ok: false, error: e.message }, 400);
    }
  }

  // Quitar el Twitch vinculado: los canjes que haga después ya no llegan a esta cuenta
  if (p === '/api/gacha/desvincular-twitch' && req.method === 'POST') {
    const u = usuarioDeSesion(req);
    if (!u) return json(res, { ok: false, error: 'Entra con tu cuenta de Discord' }, 401);
    try {
      await desvincularTwitch(u);
      return json(res, { ok: true, usuario: estadoDe(u) });
    } catch (e) {
      return json(res, { ok: false, error: e.message }, 400);
    }
  }

  // Lo mismo con el Kick vinculado
  if (p === '/api/gacha/desvincular-kick' && req.method === 'POST') {
    const u = usuarioDeSesion(req);
    if (!u) return json(res, { ok: false, error: 'Entra con tu cuenta de Discord' }, 401);
    try {
      await desvincularKick(u);
      return json(res, { ok: true, usuario: estadoDe(u) });
    } catch (e) {
      return json(res, { ok: false, error: e.message }, 400);
    }
  }

  // Fundir repetidas: cada 5 copias que sobran se cambian por un sobre. Las BOOST que están en la alineación no se tocan
  if (p === '/api/gacha/fundir' && req.method === 'POST') {
    const u = usuarioDeSesion(req);
    if (!u) return json(res, { ok: false, error: 'Entra con tu cuenta de Discord para fundir cartas' }, 401);
    try {
      const { cartas } = await leerCuerpo(req);
      const enUso = (infoFantasy(u).yo?.alineacion?.boosts || []).filter(Boolean).map(b => b.carta);
      const r = await fundirRepetidas(u, cartas, id => enUso.filter(x => x === id).length);
      return json(res, { ok: true, ...r, usuario: estadoDe(u) });
    } catch (e) {
      return json(res, { ok: false, error: e.message }, 400);
    }
  }

  // Fusión por tiers: 3 repetidas de la misma tier por una carta de la siguiente. Las BOOST alineadas no se tocan
  if (p === '/api/gacha/fundir-tier' && req.method === 'POST') {
    const u = usuarioDeSesion(req);
    if (!u) return json(res, { ok: false, error: 'Entra con tu cuenta de Discord para mejorar cartas' }, 401);
    try {
      const { cartas } = await leerCuerpo(req);
      const enUso = (infoFantasy(u).yo?.alineacion?.boosts || []).filter(Boolean).map(b => b.carta);
      const r = await fundirPorTier(u, cartas, id => enUso.filter(x => x === id).length);
      return json(res, { ok: true, ...r, usuario: estadoDe(u) });
    } catch (e) {
      return json(res, { ok: false, error: e.message }, 400);
    }
  }

  if (p === '/api/tierlist') return json(res, vistaTierlist());

  if (p === '/api/fantasy') return json(res, { ...infoFantasy(usuarioDeSesion(req)), premios: premiosPublicos(), sobresPremio: estado.jornadaAuto.premios });

  // La tier list de cada espectador (server/mitierlist.js): a quién se puede colocar, la suya y guardarla
  if (p === '/api/mitierlist') {
    const u = usuarioDeSesion(req);
    if (req.method === 'GET') {
      return json(res, { entrado: Boolean(u), nombre: u?.nombre || null, login: loginActivo(), ...candidatos(), mia: tierlistDe(u), publicarDiscord: discordActivo('mitierlist') });
    }
    if (req.method !== 'POST') return json(res, { ok: false, error: 'Método no permitido' }, 405);
    if (!u) return json(res, { ok: false, error: 'Entra con tu cuenta de Discord para guardarla' }, 401);
    try { return json(res, { ok: true, mia: await guardarTierlistPublico(u, await leerCuerpo(req, 50000)) }); }
    catch (e) { return json(res, { ok: false, error: e.message }, 500); }
  }

  // Publicar en el canal de Discord la imagen que dibuja la página: la colección o la alineación del que ha
  // entrado, o la tier list (el staff, con la contraseña del panel). El texto lo pone discord.js con estos datos
  if (p === '/api/discord/publicar' && req.method === 'POST') {
    const tipo = url.searchParams.get('tipo'), u = usuarioDeSesion(req);
    const yo = tipo === 'alineacion' && u ? infoFantasy(u).yo : null;
    // La clasificación de una jornada: sus tres primeros, con los sobres si ya está cerrada
    const jornada = url.searchParams.get('jornada') || '';
    const ganadores = tipo === 'clasificacion' ? jornadasCerradas()[jornada]?.ganadores || clasificacionJornada(jornada).slice(0, 3) : [];
    const r = await atenderPublicacion({
      tipo, req, usuario: u, staff: claveBuena(req.headers['x-clave-panel']),
      datos: tipo === 'clasificacion' ? { jornada, ganadores }
        : tipo === 'coleccion' && u ? { tiene: (() => { const mias = new Set(estadoUsuario(u.id).cartas.map(c => c.id)); return cartasDeColeccion().filter(c => mias.has(c.id)).length; })(), total: cartasDeColeccion().length } : yo ? { puntos: yo.puntos, puesto: yo.puesto } : {},
      avatar: `${origen(req)}/marca/gokudo-cuadro.png`, enlace: tipo === 'mitierlist' ? `${origen(req)}/#mitierlist` : `${origen(req)}/gachapon/`,
    });
    return json(res, r.cuerpo, r.estado);
  }

  if (p === '/api/fantasy/alineacion' && req.method === 'POST') {
    const u = usuarioDeSesion(req);
    if (!u) return json(res, { ok: false, error: 'Entra con tu cuenta de Discord para alinear' }, 401);
    try {
      const slots = await leerCuerpo(req);
      return json(res, { ok: true, alineacion: await cambiarAlineacion(u, slots) });
    } catch (e) {
      return json(res, { ok: false, error: e.message }, 400);
    }
  }
  return false;
}

// ---------- servidor HTTP estático ----------
const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.md': 'text/markdown; charset=utf-8' };

// Huella de cada archivo (por su contenido, así no cambia con cada despliegue): el navegador pregunta con ella y,
// si el archivo es el mismo, no se vuelve a mandar. Se calcula una vez y se rehace si el archivo cambia
const huellas = new Map();
async function huella(archivo, s) {
  const h = huellas.get(archivo);
  if (h && h.mtimeMs === s.mtimeMs && h.size === s.size) return { etag: h.etag, datos: null };
  const datos = await readFile(archivo);
  const etag = `"${crypto.createHash('sha1').update(datos).digest('base64url').slice(0, 20)}"`;
  huellas.set(archivo, { mtimeMs: s.mtimeMs, size: s.size, etag });
  return { etag, datos };
}

// Los comandos del bot en el servidor de Discord (/reclutar) y los tickets: Discord los manda aquí firmados. La IA de
// los tickets lee la liga en vivo (calendario, clasificación y fechas, como /api/competicion), las cartas del gachapon y
// los puntos de fantasy de cada jugador
// El contexto compartido de los bots (server/contexto.js): Postgres con pgvector (DATABASE_URL, el contenedor «db» del
// server casero) y embeddings locales. Sin DATABASE_URL (o con CONTEXTO=0), los bots siguen por ramas, como antes
const baseContexto = process.env.CONTEXTO === '0' ? null : await crearBase().catch(e => { console.error('Contexto: sin base de datos:', e.message); return null; });
const contextoBots = crearContexto({ db: baseContexto, embeddings: baseContexto ? crearEmbeddings() : null });
let sincronizacion = null;
const comandosDiscord = crearComandos({ tickets: { datosLiga: () => conCambios(competicion(calendarioActual(), todas())),
  cartas: () => ({ catalogo: catalogo(), puntos: puntosDeJugadores() }),
  buscador: contextoBots, alAprender: () => sincronizacion?.aprendido() } });
// Lo que se guarda en el contexto (server/contexto-fuentes.js); lo aprendido, cuando SrDirector ya lo ha leído de la hoja
sincronizacion = crearSincronizacion(contextoBots, { clanes: clanesConPlantilla, cronicas: todasLasCronicas, nombre: nombreFamilia,
  memoria: () => { const m = comandosDiscord.tickets?.memoria; return m?.cargada?.() ? m.todos() : null; } });
alGuardarCronica(c => contextoBots.activo() && sincronizacion.cronica(c));
// !pregunta en los chats de Kick y Twitch (server/preguntas-chat.js), con el mismo contexto
const preguntasChat = crearPreguntasChat({ buscador: contextoBots, clanes: CLANES, datosLiga: () => conCambios(competicion(calendarioActual(), todas())),
  saber: () => readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'discord', 'tickets-saber.md'), 'utf8') });
const chatTwitch = crearChatTwitch({ helix, conToken: conTokenCanal, canal: idCanalTwitch, preguntar: x => preguntasChat.responder(x),
  activo: () => Boolean(estadoCanal().conectado && estadoCanal().chat && preguntasChat.activo()) });
alCambiarCanal(() => chatTwitch.arrancar());
// Y SrDirector, conectado al gateway, contesta cuando lo mencionan (@SrDirector) en el chat
comandosDiscord.arrancarGateway();
// El tablón de scrims: carga las ofertas guardadas y borra cada pocos minutos las que ya han empezado
comandosDiscord.arrancarScrims();

// Red de seguridad (EGM 22/11, B1): un fallo sin atender en una petición contesta 500 y no tumba la web
const servidor = http.createServer(async (req, res) => {
  try { await atender(req, res); } catch (e) {
    console.error('Petición', req.method, req.url?.split('?')[0], 'falló:', e?.message || e);
    try { if (!res.headersSent) json(res, { ok: false, error: 'Error interno' }, 500); else res.end(); } catch { /* conexión cerrada */ }
  }
});
process.on('unhandledRejection', e => console.error('Promesa sin atender:', e?.message || e));
async function atender(req, res) {
  const url = new URL(req.url, 'http://x');
  // Avisos de Kick (webhooks), firmados por Kick: la dirección que va en la app de kick.com/settings/developer
  if (url.pathname === '/webhooks/kick' && req.method === 'POST') {
    try {
      const r = await atenderWebhookKick(req, { web: origen(req) });
      return json(res, r.cuerpo, r.estado);
    } catch (e) {
      console.error(url.pathname, e);
      return json(res, { ok: false }, 500);
    }
  }
  // Riot avisa aquí al acabar cada partida jugada con uno de nuestros códigos de torneo (server/torneo.js). Se contesta
  // 200 siempre que el cuerpo se lea, para que Riot no repita el aviso; los que no son nuestros se ignoran
  if (url.pathname === '/api/torneo/riot' && req.method === 'POST') {
    try {
      const r = await torneo.aviso(await leerCuerpo(req, 20_000));
      if (!r.ok) console.error('Aviso de Riot ignorado:', r.error);
      return json(res, { ok: true });
    } catch (e) {
      return json(res, { ok: false, error: e.message }, 400);
    }
  }
  if (url.pathname === '/discord/interacciones' && req.method === 'POST') {
    try {
      const r = await comandosDiscord.atender(req);
      return json(res, r.cuerpo, r.estado);
    } catch (e) {
      console.error(url.pathname, e);
      return json(res, { error: 'Algo ha fallado' }, 500);
    }
  }
  const rutaSesion = url.pathname.startsWith('/auth/') || url.pathname.startsWith('/api/gacha') || url.pathname.startsWith('/api/fantasy') || url.pathname === '/api/tierlist' || url.pathname === '/api/mitierlist'
    || url.pathname.startsWith('/api/discord');
  try {
    if (rutaSesion && await rutasSesion(req, res, url)) return;
  } catch (e) {
    console.error(url.pathname, e);
    if (!res.headersSent) return json(res, { ok: false, error: 'Algo ha fallado en la web: prueba otra vez' }, 500);
    return;
  }
  // ---------- Crónicas de las partidas (server/cronicas.js) ----------
  // Lo que enseña la portada: los enfrentamientos del último día de partidas, con su resultado y su crónica
  if (url.pathname === '/api/cronicas' && req.method === 'GET') return json(res, ultimoDiaDePartidas());
  // El realizador manda el texto y el resumen de una partida que acaba de terminar: se guardan y van a #resultados
  if (url.pathname === '/api/cronicas/partida' && req.method === 'POST') return recibirCronica(req, res);
  // La portada: si el canal está en directo en Kick (lo sabe por el aviso de Kick, server/kick-bot.js)
  if (url.pathname === '/api/directo') return json(res, { kick: estadoDirectoKick() });
  if (url.pathname === '/api/clanes') {
    await refrescarPlantillas();
    res.writeHead(200, { 'Content-Type': TIPOS['.json'], 'Cache-Control': 'no-cache' });
    return res.end(JSON.stringify({ clanes: clanesConPlantilla(), roles: ROLES }));
  }
  const sim = url.searchParams.has('simulacion') ? temporadaSimulada() : null;
  if (url.pathname === '/api/liga') {
    res.writeHead(200, { 'Content-Type': TIPOS['.json'], 'Cache-Control': 'no-cache' });
    return res.end(JSON.stringify(sim ? { ...statsLiga({ partidas: sim.partidas }), simulacion: true } : statsLiga()));
  }
  if (url.pathname === '/api/competicion') {
    res.writeHead(200, { 'Content-Type': TIPOS['.json'], 'Cache-Control': 'no-cache' });
    const datos = sim ? competicion(sim.calendario, sim.partidas, {}) : conCambios(competicion(calendarioActual(), todas()));
    return res.end(JSON.stringify({ ...datos, simulacion: Boolean(sim) }));
  }
  // El postdraft del overlay: lo que lleva cada jugador con su campeón y en general, su carta y los dos clanes
  if (url.pathname === '/api/previa') return json(res, previa(estado, sim ? { partidas: sim.partidas, filas: [] } : undefined));
  // Fichas de la web: un jugador (por su puesto, CLAN-ROL) con su carta y sus números, y un clan
  if (url.pathname === '/api/jugador' || url.pathname === '/api/clan') {
    const ficha = (url.pathname === '/api/jugador' ? fichaJugador : fichaClan)(url.searchParams.get('id') || '');
    return ficha ? json(res, ficha) : json(res, { error: 'No existe' }, 404);
  }
  if (url.pathname === '/api/diagnostico') {
    res.writeHead(200, { 'Content-Type': TIPOS['.json'], 'Cache-Control': 'no-cache' });
    return res.end(JSON.stringify({ hoja: estadoHoja() }));
  }
  if (url.pathname === '/salud') { res.writeHead(200); return res.end('ok'); }
  // La entrada del panel (public/panel/entrada.js) pregunta aquí si la contraseña vale. Quien falla muchas seguidas espera
  if (url.pathname === '/api/clave') {
    if (req.method !== 'POST') return json(res, { ok: false, error: 'Método no permitido' }, 405);
    const c = await claveConFreno(req);
    return c.ok ? json(res, { ok: true }) : json(res, { ok: false, error: c.error }, c.codigo);
  }
  // Alertas de Twitch (22/11): la URL de origen del navegador del grupo «Gokudō» lleva un token, así que no va en el repo
  // ni en el zip del realizador. La guarda Pacopepe en TWITCH_ALERTAS_URL del .env del server y el realizador la pide
  // aquí al configurar OBS, con la contraseña del panel (POST, nunca en la dirección). Sin variable: url null
  if (url.pathname === '/api/realizador/alertas-twitch') {
    if (req.method !== 'POST') return json(res, { ok: false, error: 'Método no permitido' }, 405);
    const c = await claveConFreno(req);
    if (!c.ok) return json(res, { ok: false, error: c.error }, c.codigo);
    // Sin PANEL_CLAVE propia la contraseña es la de ejemplo del repo: el token no se da
    return json(res, { ok: true, url: process.env.PANEL_CLAVE ? urlAlertasTwitch() : null });
  }
  // El puente del PC del espectador manda aquí la partida cada segundo (con la contraseña del panel)
  if (url.pathname === '/api/partida') {
    if (req.method === 'GET') return json(res, resumenPartida());
    if (req.method !== 'POST') return json(res, { ok: false, error: 'Método no permitido' }, 405);
    const c = comprobarClave(ipDe(req), req.headers['x-clave']);
    if (!c.ok) return json(res, { ok: false, error: c.error }, c.codigo);
    try {
      const cuerpo = await leerCuerpo(req, 3e6);
      if (enPrueba() && !cuerpo.sinPartida) pararPrueba();  // llega una partida de verdad: fuera la prueba
      // El puente sigue con una partida que ya estaba mandando antes de que la web se reiniciara
      if (cuerpo.continua && !cuerpo.sinPartida && !busquedaTocada && !estado.buscarPartida.activa) {
        estado.buscarPartida.activa = true;
        emitir();
      }
      const partida = recibirPartida(cuerpo);
      // La partida que se buscaba ha terminado y el cliente ya la ha cerrado: se deja de buscar
      // (al acabar el siguiente draft vuelve a buscar sola)
      if (cuerpo.sinPartida && partida.terminada && !partida.prueba && estado.buscarPartida.activa && partida.numero !== numeroDesarmado) {
        numeroDesarmado = partida.numero;
        estado.buscarPartida.activa = false;
        ponerGrafico(null);  // el línea por línea no pasa a la siguiente partida
        emitir();
      }
      // También los latidos: así el panel sabe si el puente está abierto y si está buscando
      emitirPartida(partida);
      return json(res, { ok: true, sesion: SESION, tiempo: partida.tiempo, buscar: estado.buscarPartida.activa, ocultarMarcador: estado.partidaVisible,
        reenviar: Boolean(partida.reenviar), sinReconocer: partida.eventosSinReconocer });
    } catch (e) {
      return json(res, { ok: false, error: e.message }, 400);
    }
  }
  // El puente, comprimido al vuelo con lo que hay en puente/ para que la descarga no se quede atrás
  // Descargas de la guía: el puente del marcador y el realizador de cada PC (server/descargas.js)
  // Qué versión del realizador se reparte y la huella de cada zip (botón «Actualizar» de los PCs)
  if (url.pathname === '/puente/realizador-version.json') {
    try { return json(res, await versionRealizador()); } catch (e) { return json(res, { ok: false, error: e.message }, 500); }
  }
  const descarga = url.pathname.match(/^\/puente\/([a-z0-9-]+\.zip)$/)?.[1];
  if (descarga && DESCARGAS[descarga]) {
    try {
      const zip = await zipDescarga(descarga);
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${descarga}"`, 'Cache-Control': 'no-cache' });
      return res.end(zip);
    } catch (e) {
      console.error(`Zip ${descarga}:`, e.message);
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('No se ha podido preparar la descarga');
    }
  }
  let ruta = decodeURIComponent(url.pathname);
  if (ruta.endsWith('/')) ruta += 'index.html';
  // Los dibujos de las cartas salen de su carpeta, que en las pruebas y la vista previa es otra (CARPETA_CARTAS)
  const [raiz, relativa] = ruta.startsWith('/cartas/') ? [CARPETA_ARTE, ruta.slice('/cartas'.length)] : [PUBLICO, ruta];
  const archivo = path.join(raiz, path.normalize(relativa));
  if (!archivo.startsWith(raiz)) { res.writeHead(403); return res.end(); }
  try {
    const s = await stat(archivo);
    if (s.isDirectory()) { res.writeHead(302, { Location: `${url.pathname}/` }); return res.end(); }
    const { etag, datos } = await huella(archivo, s);
    // Las imágenes se guardan un día (y después se sirven de la caché mientras se comprueba si han cambiado). El arte
    // de las cartas se pide con ?v=fecha del archivo: si cambia el dibujo, cambia la dirección. Las páginas, los
    // estilos y el código se comprueban siempre, pero solo se vuelven a bajar si han cambiado (ETag)
    const cache = ruta.startsWith('/cartas/') && url.searchParams.has('v') ? 'public, max-age=31536000, immutable'
      : /\/(ddragon|logos|marca|clanes|cartas)\//.test(ruta) ? 'public, max-age=86400, stale-while-revalidate=604800' : 'no-cache';
    // (el proxy de Render comprime y devuelve la huella como «débil», W/"…": se compara sin esa marca)
    const pedidas = String(req.headers['if-none-match'] || '').split(',').map(h => h.trim().replace(/^W\//, ''));
    if (pedidas.includes(etag)) { res.writeHead(304, { ETag: etag, 'Cache-Control': cache }); return res.end(); }
    res.writeHead(200, { 'Content-Type': TIPOS[path.extname(archivo)] || 'application/octet-stream', 'Cache-Control': cache, ETag: etag });
    res.end(datos || await readFile(archivo));
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('No encontrado');
  }
}

// Dos WebSocket en el mismo servidor: /ws (panel, overlays) y /realizador (puente entre los PCs del realizador)
const wss = new WebSocketServer({ noServer: true });
const salasRealizador = crearSalasRealizador();
servidor.on('upgrade', (req, socket, head) => {
  const ruta = new URL(req.url, 'http://localhost').pathname;
  if (ruta === '/ws') wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
  else if (ruta === '/realizador') salasRealizador.handleUpgrade(req, socket, head);
  else socket.destroy();
});
wss.on('connection', (ws, req) => {
  ws.ip = ipDe(req);
  clientes.add(ws);
  ws.canal = new URL(req.url, 'http://localhost').searchParams.get('canal');
  ws.send(JSON.stringify({ tipo: 'hola', version: VERSION }));
  if (!CANALES_SUELTOS.has(ws.canal)) {
    ws.send(JSON.stringify({ tipo: 'estado', estado }));
    ws.send(JSON.stringify({ tipo: 'partida', partida: resumenPartida() }));
  }
  if (ws.canal !== 'alertas') ws.send(JSON.stringify({ tipo: 'sorteo', sorteo: sorteo.vista() }));
  ws.on('close', () => clientes.delete(ws));
  // Una trama mal formada (o demasiado grande) da un error en esa conexión, que ws cierra sola. Sin quien lo escuche,
  // el error tumbaba la web entera
  ws.on('error', e => console.error('WebSocket /ws:', e.message));
  ws.vivo = true;
  ws.on('pong', () => { ws.vivo = true; });
  ws.on('message', async raw => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || m.tipo !== 'accion') return;
    const c = comprobarClave(ws.ip, m.clave);
    if (!c.ok) return ws.send(JSON.stringify({ tipo: 'respuesta', id: m.id, ok: false, error: c.error }));
    try {
      const r = await accion(m.accion, m.datos);
      ws.send(JSON.stringify({ tipo: 'respuesta', id: m.id, ...r }));
      // Los datos adelantados del PC 1 llegan cada pocos segundos y no cambian el estado: la partida ya se emite sola.
      // La sala del realizador tampoco (y se pide a menudo)
      if (m.accion !== 'adelanto' && m.accion !== 'salaRealizador') emitir();
    } catch (e) {
      console.error(e);
      ws.send(JSON.stringify({ tipo: 'respuesta', id: m.id, ok: false, error: e.message }));
    }
  });
});

// Mantiene vivas las conexiones (Render corta las que están inactivas) y suelta las que no contestan al latido anterior:
// una pantalla que se quedó sin red sin cerrar la conexión seguía recibiendo (en el vacío) cada estado y cada partida
setInterval(() => {
  for (const ws of clientes) {
    if (!ws.vivo) { ws.terminate(); continue; }
    ws.vivo = false;
    if (ws.readyState === 1) ws.ping();
  }
}, 25000);

await Promise.all([cargar(), cargarPlantillas(), cargarCalendario(), cargarAjustes()]);
await Promise.all([cargarTierlist(), cargarGacha(), cargarTierlistsPublico(), cargarCronicas()]);
// El sorteo que estaba en marcha cuando la web se reinició sigue en la misma bola (si no se guardó ya el calendario)
try {
  const enCurso = JSON.parse(ajuste('sorteo_en_curso') || 'null');
  if (enCurso && !(calendarioActual() && !enCurso.ensayo) && sorteo.reanudar(enCurso)) console.log(`Sorteo reanudado en la bola ${enCurso.sacadas}`);
} catch (e) { console.error('No se pudo reanudar el sorteo:', e.message); }
// Plantillas y tiers que el usuario ha dictado para la web publicada (data-proyecto/importaciones.json), una vez cada una
await aplicarImportaciones().then(h => { if (h.length) console.log(`Importado en la hoja: ${h.join(', ')}`); },
  e => console.error('Importaciones sin hacer:', e.message));
await cargarFantasy();
// Si la temporada del gachapon es nueva y aún no se ha estrenado, se estrena: todos de cero, con su cuenta. Si falla (la
// hoja no responde), la web arranca igual y se vuelve a intentar en el siguiente arranque
// Al estrenarla, las alineaciones (que también empiezan vacías) se abren: si estaban cerradas por una jornada o por un
// draft de prueba, nadie podría alinear sus cartas nuevas
// Las cartas especiales que se regalan a todos (data-proyecto/cartas-especiales.json): una vez, tras el estreno
const regaloEspeciales = () => regalarEspeciales().then(r => { for (const x of r || []) console.log(`Carta ${x.carta} regalada a ${x.cuentas} cuentas`); },
  e => console.error('Cartas especiales sin regalar:', e.message));
await estrenarTemporada().then(async r => {
  if (!r) return;
  console.log(`Temporada ${estadoTemporada().numero} del gachapon estrenada: ${r.cuentas} cuentas empiezan de cero`);
  await cerrarAlineaciones(false).catch(e => console.error('Alineaciones sin abrir al estrenar la temporada:', e.message));
}, e => console.error('Temporada del gachapon sin estrenar:', e.message));
await regaloEspeciales();
await cargarPartida();
await cargarCanal().catch(e => console.error('Canal de Twitch:', e.message));
await cargarCanalKick().catch(e => console.error('Canal de Kick:', e.message));
cargarBotKick();
// El contexto de los bots se llena por detrás (la primera vez, unos minutos en el server: calcula los embeddings de todo)
if (contextoBots.activo()) sincronizacion.arrancar().catch(e => console.error('Contexto:', e.message));
estado.hoja = estadoHoja();
estado.fantasy.cerrado = alineacionesCerradas();
// Lo que el panel tenía puesto antes del reinicio (y, si estaba conectado a DraftCore, se vuelve a conectar)
const guardado = restaurarEstado(estado);
ajustarIngame(estado.ingame);
if (guardado.restaurado) {
  if (draftCompleto(estado.draft)) draftCompletoDesde = 1;
  busquedaTocada = Boolean(guardado.reciente);
  estadoYaGuardado(fotoActual);
  if (guardado.enlace) { conectarDraftCore(guardado.enlace); quiereDraftCore = Boolean(estado.fuente.codigo); }
  actualizarVista();
  console.log(`Estado del panel recuperado: ${estado.config.jornada}, ${estado.equipos.azul.clan} vs ${estado.equipos.rojo.clan}`);
}
// Al apagarse (una actualización en Render), se guarda lo que estuviera pendiente
for (const senal of ['SIGTERM', 'SIGINT']) {
  process.once(senal, async () => {
    await Promise.race([guardarEstadoYa(), new Promise(r => setTimeout(r, 4000))]).catch(() => {});
    process.exit(0);
  });
}
servidor.listen(PUERTO, () => {
  console.log(`TENKA ICHI Draft en http://localhost:${PUERTO}`);
  console.log(`  Panel:   http://localhost:${PUERTO}/panel/`);
  console.log(`  Overlay: http://localhost:${PUERTO}/overlay/`);
});
