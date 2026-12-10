// Cartão do pareamento do WhatsApp (MCP App). Roda dentro do app do Claude, numa área isolada.
// Adaptado do cartão do MCP do Instagram (ui/confirmar.js), já provado no Claude Desktop.
//
// 0.27.0: o cartão é SÓ do pareamento (wa_parear), porque ele mostra o QR (ou o código de 8 letras). As outras ações
// pedem o "sim" no formulário do próprio app, sem cartão. Um resultado que não seja do pareamento só mostra o texto.
//
// Recebe a prévia em `_meta.previa` e o código em `_meta.codigo` (o modelo não vê o `_meta`). O `structuredContent`
// tem `pedido`, `para_o_claude` e `se_o_cartao_nao_apareceu`; o cartão só lê `pedido`. A prévia traz o aviso de risco
// (`riscos`), o `destaque` (pareamento por código: o número) e os `detalhes`.
// Clique no botão de ação:
//  - o app do Claude declara `serverTools` -> chama `wa_confirmar_tela` direto;
//  - senão (aba Code) -> manda no chat "Confirmo o pedido <id>, código <codigo>." (confirmacaoPeloChat). Desde a 0.16.0,
//    pelo chat vai o código DE CONVERSA (codigoDeConversa, calculado aqui na hora do clique); o `_meta.codigo` é o de
//    tela, que só o wa_confirmar_tela aceita.
// Pareamento confirmado:
//  - com serverTools: o cartão consulta `wa_estado_pareamento_tela` de 2 em 2 s e desenha o QR, com a contagem de
//    60 s, até "Conectado como …";
//  - sem serverTools (aba Code): o modelo chama wa_confirmar e o RESULTADO dele desenha um cartão novo com o QR
//    (`_meta.pareamento` e `_meta.qr_matriz`). Esse cartão não consulta nada: mostra o QR com a contagem e os botões
//    "Mostrar novo QR" (o modelo chama wa_qr, que desenha outro cartão) e "Já escaneei" (o modelo confere com wa_estado).
// O QR vem como matriz e é desenhado aqui num <svg> (ui/qr.js), com fundo branco fixo mesmo no tema escuro.
// Cartão recriado pelo app: ao abrir, pergunta `wa_estado_pedido_tela` e se ajusta (um segundo clique nunca reenvia).
import { App, applyDocumentTheme, applyHostStyleVariables, applyHostFonts } from "@modelcontextprotocol/ext-apps/app-with-deps";
import { aguardarEnvio, planoDaSituacao } from "./situacao.js";
import { acompanharPareamento, argumentosDoClique, botaoDoModo, fraseDaEtapa, lerEtapa, mensagemJaEscaneei, mensagemNovoQr, rotuloDaContagem, rotuloDaContagemSemServidor, segundosQueFaltam } from "./pareamento.js";
import { caminhoDoQr } from "./qr.js";
import { confirmacaoPeloChat, destaqueParaMostrar, separarDetalhes } from "./edicao.js";

const app = new App({ name: "whatsapp-confirmar", version: "1.0.0" }, {});
const $ = (id) => document.getElementById(id);

let pedido = null; // { id, codigo }
let travado = false;
let encerrado = false; // pedido já usado ou cancelado: o cartão nunca mais destrava
let cliqueDado = false; // o dono clicou: a consulta de estado que voltar depois não mexe mais no cartão
let geracao = 0; // cada resultado de ferramenta recebido abre uma geração; consulta de geração velha é descartada
let relogioDoQr = null;
let modo = "qr"; // 0.30.1: a escolha do cartão ("Mostrar QR" ou "Usar código"), só com serverTools e pedido sem modo

function el(tag, classe, texto) {
  const e = document.createElement(tag);
  if (classe) e.className = classe;
  if (texto !== undefined) e.textContent = texto;
  return e;
}

function aplicarContexto(ctx) {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles && ctx.styles.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx.styles && ctx.styles.css && ctx.styles.css.fonts) applyHostFonts(ctx.styles.css.fonts);
  const z = ctx.safeAreaInsets;
  if (z) {
    const r = document.documentElement.style;
    r.setProperty("--safe-top", z.top + "px");
    r.setProperty("--safe-right", z.right + "px");
    r.setProperty("--safe-bottom", z.bottom + "px");
    r.setProperty("--safe-left", z.left + "px");
  }
}

const temServerTools = () => Boolean(app.getHostCapabilities() && app.getHostCapabilities().serverTools);

function mostrarEstado(texto, tipo) {
  const e = $("estado");
  if (!e) return;
  e.textContent = texto;
  e.className = "estado" + (tipo ? " " + tipo : "");
}

function atualizarBotoes() {
  const cancelar = $("cancelar");
  if (cancelar) cancelar.disabled = travado;
  const acao = $("acao");
  if (acao) acao.disabled = travado;
}

function travar(valor) {
  travado = valor || encerrado;
  atualizarBotoes();
}

function encerrar() {
  encerrado = true;
  travar(true);
}

/** O cartão do aviso de risco: título, destaque, riscos, detalhes ("Ver detalhes"), a área do QR e os dois botões. */
function desenhar(sc) {
  const raiz = $("previa");
  raiz.replaceChildren();
  raiz.className = "cartao";
  raiz.append(el("p", "conta", "WhatsApp pessoal · pedido " + (sc.pedido || "?")));
  raiz.append(el("h1", "", sc.titulo || "Conectar o WhatsApp a este computador"));
  const destaque = destaqueParaMostrar(sc);
  if (destaque) raiz.append(el("p", "destaque", destaque));

  if (Array.isArray(sc.riscos) && sc.riscos.length > 0) {
    const lista = el("ul", "riscos");
    for (const r of sc.riscos) if (typeof r === "string") lista.append(el("li", "", r));
    raiz.append(lista);
  }

  const { aVista, recolhidas } = separarDetalhes(sc.detalhes);
  const listaDe = (linhas) => {
    const lista = el("ul", "detalhes");
    for (const d of linhas) lista.append(el("li", "", d));
    return lista;
  };
  if (aVista.length > 0) raiz.append(listaDe(aVista));
  if (recolhidas.length > 0) {
    const mais = el("details", "mais");
    mais.append(el("summary", "", "Ver detalhes (" + recolhidas.length + ")"), listaDe(recolhidas));
    raiz.append(mais);
  }

  // 0.30.1, ticket 03: a escolha do modo, antes do aceite do risco. Só quando o clique chega ao servidor (serverTools) e o
  // pedido não veio com o modo dito na conversa; na aba Code vale o modo escolhido na conversa.
  modo = "qr";
  if (sc.escolher_modo === true && temServerTools()) {
    const escolha = el("div", "escolha");
    escolha.append(el("p", "", "Como você quer conectar?"));
    const botaoQr = el("button", "modo", "Mostrar QR");
    botaoQr.type = "button";
    const botaoCodigo = el("button", "modo", "Usar código");
    botaoCodigo.type = "button";
    const campo = el("label", "numero");
    campo.hidden = true;
    campo.append(el("span", "", "Número do WhatsApp com DDI e DDD (ex.: 5511999998888). No celular, você digita o código em Aparelhos conectados > Conectar com número de telefone."));
    const entrada = document.createElement("input");
    entrada.id = "numero";
    entrada.type = "tel";
    entrada.autocomplete = "off";
    entrada.inputMode = "numeric";
    entrada.maxLength = 30;
    campo.append(entrada);
    const escolher = (novo) => {
      modo = novo;
      botaoQr.setAttribute("aria-pressed", String(novo === "qr"));
      botaoCodigo.setAttribute("aria-pressed", String(novo === "codigo"));
      campo.hidden = novo !== "codigo";
      const acao = $("acao");
      if (acao) acao.textContent = botaoDoModo(novo);
    };
    botaoQr.addEventListener("click", () => escolher("qr"));
    botaoCodigo.addEventListener("click", () => escolher("codigo"));
    escolha.append(botaoQr, botaoCodigo, campo);
    raiz.append(escolha);
    queueMicrotask(() => escolher("qr"));
  }

  const qr = el("div", "qr");
  qr.id = "qr";
  qr.hidden = true;
  raiz.append(qr);

  const botoes = el("div", "botoes");
  botoes.id = "botoes";
  const cancelar = el("button", "", "Cancelar");
  cancelar.id = "cancelar";
  cancelar.type = "button";
  const acao = el("button", "acao", sc.botao || "Entendo o risco, mostrar o QR");
  acao.id = "acao";
  acao.type = "button";
  botoes.append(cancelar, acao);
  raiz.append(botoes, el("p", "estado"));
  raiz.lastChild.id = "estado";

  cancelar.addEventListener("click", () => decidir("cancelar"));
  acao.addEventListener("click", () => decidir("confirmar"));
  mostrarEstado("Clique uma vez e espere.");
  $("esqueleto").hidden = true;
  raiz.hidden = false;
  atualizarBotoes();
}

function textoDoResultado(r) {
  const bloco = r && Array.isArray(r.content) ? r.content.find((c) => c.type === "text") : null;
  return bloco ? bloco.text : "";
}

/** O QR num <svg> montado aqui (sem imagem em data URL): fundo branco fixo e módulos pretos, com a margem clara. */
function svgDoQr(matriz) {
  const { lado, d } = caminhoDoQr(matriz);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 " + lado + " " + lado);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "QR para conectar o WhatsApp a este computador");
  svg.setAttribute("shape-rendering", "crispEdges");
  const fundo = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  fundo.setAttribute("width", String(lado));
  fundo.setAttribute("height", String(lado));
  fundo.setAttribute("fill", "#ffffff");
  const modulos = document.createElementNS("http://www.w3.org/2000/svg", "path");
  modulos.setAttribute("d", d);
  modulos.setAttribute("fill", "#000000");
  svg.append(fundo, modulos);
  return svg;
}

/**
 * Desenha uma etapa do pareamento: QR com contagem, ou a frase da etapa. `semServidor`: o cartão não se atualiza
 * sozinho (aba Code); quando a contagem acaba, o QR fica apagado e o texto manda clicar em "Mostrar novo QR".
 */
function mostrarEtapa(e, semServidor = false) {
  const area = $("qr");
  if (!area) return;
  if (relogioDoQr) {
    clearInterval(relogioDoQr);
    relogioDoQr = null;
  }
  area.replaceChildren();
  if (e.etapa === "qr" && e.matriz) {
    const svg = svgDoQr(e.matriz);
    const contagem = el("p", "contagem");
    const recebidoEm = Date.now();
    const tique = () => {
      const faltam = segundosQueFaltam(e.segundos, recebidoEm, Date.now());
      contagem.textContent = semServidor ? rotuloDaContagemSemServidor(faltam) : rotuloDaContagem(faltam);
      if (semServidor && faltam <= 0) {
        svg.classList.add("vencido");
        clearInterval(relogioDoQr);
        relogioDoQr = null;
      }
    };
    tique();
    if (e.segundos > 0) relogioDoQr = setInterval(tique, 1_000);
    area.append(svg, contagem);
    area.hidden = false;
    mostrarEstado(fraseDaEtapa(e));
    return;
  }
  if (e.etapa === "codigo" && e.codigo) {
    area.append(el("p", "codigo-de-pareamento", e.codigo));
    area.hidden = false;
    mostrarEstado(fraseDaEtapa(e));
    return;
  }
  area.hidden = true;
  mostrarEstado(fraseDaEtapa(e), e.etapa === "conectado" ? "ok" : e.etapa === "expirado" || e.etapa === "parado" || e.etapa === "inexistente" ? "erro" : "");
}

/** Pareamento confirmado: esconde os botões e acompanha o QR até conectar, vencer ou parar. */
async function acompanharQr(minhaGeracao) {
  const botoes = $("botoes");
  if (botoes) botoes.hidden = true;
  mostrarEstado("Gerando o QR…");
  const id = pedido.id;
  await acompanharPareamento({
    consultar: () => app.callServerTool({ name: "wa_estado_pareamento_tela", arguments: { id } }),
    mostrar: mostrarEtapa,
    esperar: (ms) => new Promise((pronto) => setTimeout(pronto, ms)),
    agora: () => Date.now(),
    cancelado: () => minhaGeracao !== geracao,
  });
  if (relogioDoQr) {
    clearInterval(relogioDoQr);
    relogioDoQr = null;
  }
}

async function decidir(decisao) {
  if (travado || !pedido) return;
  let argumentos = { id: pedido.id, codigo: pedido.codigo };
  if (decisao === "confirmar" && temServerTools()) {
    // 0.30.1: com "Usar código", o número é conferido aqui (e de novo no servidor); inválido não conecta.
    const numero = $("numero");
    const a = argumentosDoClique(pedido, modo, numero ? numero.value : "");
    if (!a.ok) {
      mostrarEstado(a.erro, "erro");
      return;
    }
    argumentos = a.argumentos;
  }
  cliqueDado = true;
  travar(true);
  mostrarEstado("Um momento… clique uma vez e espere.");
  const comServerTools = temServerTools();
  const minhaGeracao = geracao;
  try {
    if (comServerTools) {
      const r = await app.callServerTool(
        decisao === "confirmar" ? { name: "wa_confirmar_tela", arguments: argumentos } : { name: "wa_cancelar_pedido", arguments: { id: pedido.id } },
      );
      mostrarEstado(textoDoResultado(r) || (r.isError ? "Não deu certo." : "Pronto."), r.isError ? "erro" : "ok");
      encerrar();
      if (!r.isError && decisao === "confirmar") await acompanharQr(minhaGeracao);
      return;
    }
    // Aba Code: o código DE CONVERSA vai no chat (o pedido de pareamento não tem texto).
    const texto = decisao === "confirmar" ? confirmacaoPeloChat(pedido.id, pedido.codigo) : "Cancelo o pedido " + pedido.id + ".";
    const r = await app.sendMessage({ role: "user", content: [{ type: "text", text: texto }] });
    if (r && r.isError) throw new Error("o app do Claude recusou a mensagem");
    encerrar();
    mostrarEstado(decisao === "confirmar" ? "Mensagem enviada ao Claude. O QR aparece num cartão novo, logo abaixo." : "Cancelamento enviado ao Claude. Nada se conectou.", "ok");
  } catch (erro) {
    if (comServerTools) {
      mostrarEstado("Não consegui falar com o servidor: " + (erro && erro.message ? erro.message : "erro"), "erro");
      return;
    }
    mostrarEstado("O app do Claude não aceitou a mensagem. Clique de novo, uma vez, e espere.", "erro");
    travar(false);
  }
}

/** Cartão remontado: pergunta ao servidor como está o pedido e se ajusta. Se a consulta falhar, o cartão fica como está. */
async function ajustarPeloEstado(minhaGeracao) {
  if (!temServerTools()) return;
  const id = pedido.id;
  const consultar = () => app.callServerTool({ name: "wa_estado_pedido_tela", arguments: { id } });
  const superado = () => cliqueDado || encerrado || minhaGeracao !== geracao;
  try {
    let r = await consultar();
    if (superado()) return;
    let plano = planoDaSituacao(r, "parear");
    if (plano.acao === "nada") return;
    encerrar();
    mostrarEstado(plano.mensagem, plano.tipo);
    if (plano.acao === "enviando") {
      const fim = await aguardarEnvio({
        consultar,
        esperar: (ms) => new Promise((pronto) => setTimeout(pronto, ms)),
        agora: () => Date.now(),
        cancelado: () => minhaGeracao !== geracao,
      });
      if (fim === null) return;
      r = fim;
      plano = planoDaSituacao(r, "parear");
      if (plano.acao === "nada" || plano.acao === "enviando") return;
      mostrarEstado(plano.mensagem, plano.tipo);
    }
    if (plano.acao === "parear") await acompanharQr(minhaGeracao);
  } catch {
    // Consulta falhou: o cartão fica como está.
  }
}

/** Botão do cartão do QR sem serverTools: manda a mensagem no chat (precisa do clique de verdade). */
async function mandarDoCartaoDoQr(texto, botoes) {
  for (const b of botoes) b.disabled = true;
  try {
    const r = await app.sendMessage({ role: "user", content: [{ type: "text", text: texto }] });
    if (r && r.isError) throw new Error("recusada");
    mostrarEstado("Mensagem enviada ao Claude. Espere ele responder.", "ok");
  } catch {
    for (const b of botoes) b.disabled = false;
    mostrarEstado("O app do Claude não aceitou a mensagem. Clique de novo, uma vez, e espere.", "erro");
  }
}

/**
 * Cartão do QR: o resultado do wa_confirmar de um pareamento ou do wa_qr (`_meta.pareamento`). Com serverTools,
 * acompanha o pareamento como o cartão do clique; sem (aba Code), mostra o QR e os botões que falam com o Claude.
 */
function desenharPareamento(resultado) {
  const meta = resultado._meta || {};
  const id = meta.pareamento && typeof meta.pareamento.pedido === "string" ? meta.pareamento.pedido : "?";
  pedido = { id, codigo: null };
  cliqueDado = true;
  encerrado = true;
  travado = true;
  const raiz = $("previa");
  raiz.replaceChildren();
  raiz.className = "cartao";
  raiz.append(el("p", "conta", "WhatsApp pessoal · pedido " + id), el("h1", "", "Conectar o WhatsApp a este computador"));
  const qr = el("div", "qr");
  qr.id = "qr";
  qr.hidden = true;
  raiz.append(qr);
  const botoes = el("div", "botoes");
  const jaEscaneei = el("button", "", "Já escaneei");
  jaEscaneei.type = "button";
  const novo = el("button", "acao", "Mostrar novo QR");
  novo.type = "button";
  botoes.append(jaEscaneei, novo);
  const estado = el("p", "estado");
  estado.id = "estado";
  raiz.append(botoes, estado);
  $("esqueleto").hidden = true;
  raiz.hidden = false;

  const e = lerEtapa(resultado);
  if (!e) {
    botoes.hidden = true;
    mostrarEstado(textoDoResultado(resultado) || "Não deu para mostrar o QR. Peça ao Claude um QR novo.", "erro");
    return;
  }
  if (temServerTools()) {
    botoes.hidden = true;
    mostrarEtapa(e);
    if (e.etapa === "qr" || e.etapa === "gerando_qr" || e.etapa === "conectando") acompanharQr(geracao);
    return;
  }
  mostrarEtapa(e, true);
  if (e.etapa === "gerando_qr") mostrarEstado("O QR ainda não chegou. Clique em Mostrar novo QR daqui a pouco.");
  // Só há o que pedir enquanto o pareamento anda: QR na tela, QR a caminho ou QR já lido.
  botoes.hidden = !(e.etapa === "qr" || e.etapa === "gerando_qr" || e.etapa === "conectando");
  if (e.etapa === "conectando") novo.hidden = true;
  const todos = [jaEscaneei, novo];
  novo.addEventListener("click", () => mandarDoCartaoDoQr(mensagemNovoQr(id), todos));
  jaEscaneei.addEventListener("click", () => mandarDoCartaoDoQr(mensagemJaEscaneei(id), todos));
}

app.ontoolresult = (resultado) => {
  geracao++;
  const bruto = resultado.structuredContent || {};
  const meta = resultado._meta || {};
  if (!resultado.isError && meta.pareamento && typeof meta.pareamento === "object") {
    desenharPareamento(resultado);
    return;
  }
  const sc = meta.previa && typeof meta.previa === "object" ? { ...meta.previa, pedido: bruto.pedido } : bruto;
  if (!sc.pedido || !meta.codigo || sc.tipo !== "parear") {
    // Resultado sem prévia de pareamento (recusa, erro, ou o resultado de outra ferramenta): mostra o texto e mais nada.
    const bloco = $("previa");
    bloco.replaceChildren(el("p", "estado", textoDoResultado(resultado) || "Sem prévia para mostrar."));
    $("esqueleto").hidden = true;
    bloco.hidden = false;
    return;
  }
  pedido = { id: sc.pedido, codigo: meta.codigo };
  cliqueDado = false;
  encerrado = false;
  travado = false;
  desenhar(sc);
  ajustarPeloEstado(geracao);
};
app.onhostcontextchanged = (ctx) => aplicarContexto(ctx);

await app.connect();
aplicarContexto(app.getHostContext());
