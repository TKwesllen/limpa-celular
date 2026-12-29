/* Nêmesis — varre, mostra os suspeitos e limpa um Android ligado por cabo USB (ADB pelo navegador) */
(function () {
  "use strict";
  const cfg = window.APP_CONFIG || {};
  const R = window.Regras, ICONES = window.ICONES || {};
  const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_KEY);
  const $app = document.getElementById("app");

  // ---------------- utilitários ----------------
  const ic = (n, c = "") => `<svg class="ic ${c}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONES[n] || ""}</svg>`;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const gb = (kb) => (kb / 1048576).toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + " GB";
  const mb = (kb) => Math.round(kb / 1024).toLocaleString("pt-BR") + " MB";
  const PACOTE_OK = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/;
  const dataBR = (s) => { const [a, m, d] = String(s).slice(0, 10).split("-"); return d ? `${d}/${m}/${a}` : ""; };
  let avisoT;
  function aviso(msg, ruim) {
    const el = document.getElementById("aviso");
    el.innerHTML = `${ic(ruim ? "triangle-alert" : "check")}<span>${esc(msg)}</span>`;
    el.className = "aviso" + (ruim ? " ruim" : ""); el.hidden = false;
    clearTimeout(avisoT); avisoT = setTimeout(() => (el.hidden = true), ruim ? 6000 : 2600);
  }
  function checar({ error }, oque) { if (error) { console.error(error); aviso(`Erro ao ${oque}: ${error.message}`, true); throw error; } }
  const LOGO_SVG = `<svg viewBox="0 0 32 34" aria-hidden="true"><defs><linearGradient id="lgN" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#b4a6ff"/><stop offset="1" stop-color="#6b55ec"/></linearGradient></defs><path d="M16 1.5 29.5 7v11.2c0 7.6-5.6 12.4-13.5 14.3C8.1 30.6 2.5 25.8 2.5 18.2V7z" fill="url(#lgN)"/><path d="M16 1.5 29.5 7v11.2c0 7.6-5.6 12.4-13.5 14.3z" fill="#000" opacity=".12"/><path d="M10.2 25V9.4h3.1l5.6 9.6V9.4h2.9V25h-3l-5.7-9.7V25z" fill="#fff"/></svg>`;

  const st = {
    user: null, cel: null, info: null, armaz: null, apps: [], filtro: "suspeitos", marcados: new Set(),
    confiaveis: new Set(), historico: [], varreduraId: null, acoes: [], ocupado: false, progresso: null, homes: new Set(),
    acessRaw: "", desativados: new Set(), flagra: null, abertos: new Set(),
    tela: "inicio", cfg: null, inicio: null, finalizado: null,
  };
  const CFG_PADRAO = {
    rigor: "equilibrado", categorias: { limpeza: true, antivirus: true, lanterna: true, qr: true, pdf: true, propaganda: true },
    extras: [], autoBase: false, autoArquivos: false, acaoPadrao: "desativar", historicoDias: 0, tema: "escuro",
  };
  const cfgAtual = () => st.cfg || CFG_PADRAO;
  function aplicarTema() { document.documentElement.classList.toggle("claro", cfgAtual().tema === "claro"); }
  try { if (localStorage.getItem("limpa_tema") === "claro") document.documentElement.classList.add("claro"); } catch (e) { /* sem armazenamento */ }
  async function carregarConfig() {
    const r = await sb.from("limpeza_config").select("config").maybeSingle();
    checar(r, "carregar as configurações");
    const c = (r.data && r.data.config) || {};
    st.cfg = { ...CFG_PADRAO, ...c, categorias: { ...CFG_PADRAO.categorias, ...(c.categorias || {}) }, extras: Array.isArray(c.extras) ? c.extras : [] };
    aplicarTema();
  }
  async function salvarConfig(muda, redesenhar) {
    st.cfg = { ...cfgAtual(), ...muda };
    aplicarTema();
    try { localStorage.setItem("limpa_tema", st.cfg.tema); } catch (e) { /* sem armazenamento */ }
    try { checar(await sb.from("limpeza_config").upsert({ user_id: st.user.id, config: st.cfg, atualizado_em: new Date().toISOString() }, { onConflict: "user_id" }), "salvar as configurações"); aviso("Configuração salva"); }
    catch (e) { /* aviso já mostrado */ }
    // reavalia a lista com as regras novas
    if (st.ctx && st.apps.length && ["rigor", "categorias", "extras"].some((k) => k in muda)) reavaliar();
    if (redesenhar) desenhar();
  }
  function reavaliar() {
    st.ctx.config = cfgAtual(); st.ctx.confiaveis = st.confiaveis;
    st.apps = st.apps.map((a) => {
      const novo = { ...a, ...R.avaliar(a, st.ctx) };
      if (a.virus) { novo.nivel = "alto"; novo.preMarcar = true; novo.motivos = [{ t: `Vírus conhecido na base MalwareBazaar: ${a.virus.assinatura || "malware"}`, nivel: "alto" }, ...novo.motivos]; }
      return novo;
    }).sort((a, b) => ordemNivel(a.nivel) - ordemNivel(b.nivel) || a.nome.localeCompare(b.nome, "pt-BR"));
    st.marcados = new Set(st.apps.filter((a) => a.preMarcar).map((a) => a.pacote));
  }

  // ---------------- login (mesma conta dos outros apps) ----------------
  async function iniciar() {
    const { data } = await sb.auth.getSession();
    st.user = data.session ? data.session.user : null;
    if (!st.user) return telaLogin();
    document.body.classList.remove("deslogado");
    const email = st.user.email || "";
    document.getElementById("usuario").innerHTML = `<span class="usuario-ava">${esc(email.slice(0, 1).toUpperCase())}</span><div><small>Conectado como</small><b title="${esc(email)}">${esc(email)}</b></div>`;
    await Promise.all([carregarConfiaveis(), carregarConfig().catch(() => { st.cfg = { ...CFG_PADRAO }; })]);
    await limparHistoricoAntigo();
    await carregarHistorico();
    desenhar();
  }
  async function sair() {
    if (st.cel) await desconectar();
    await sb.auth.signOut(); location.reload();
  }
  // ---------------- moldura: menu lateral, topo e navegação ----------------
  let logoN = 0;
  const logoHtml = () => `<span class="logo">${LOGO_SVG.replace(/lgN/g, "lgN" + ++logoN)}</span><b class="logo-nome">NÊMESIS</b>`;
  const orbitaHtml = (tam) => `<div class="orbita ${tam}"><i class="anel a1"></i><i class="anel a2"></i><i class="anel a3"></i><i class="ponto p1"></i><i class="ponto p2"></i><i class="ponto p3"></i><span class="orbita-selo">${ic("shield-check")}</span></div>`;
  function montarMoldura() {
    document.getElementById("marcaLateral").innerHTML = logoHtml();
    document.getElementById("marcaTopo").innerHTML = logoHtml();
    document.getElementById("menu").innerHTML = [
      ["inicio", "house", "Visão geral"], ["varredura", "scan-line", "Varredura"], ["relatorios", "file-text", "Relatórios"],
      ["config", "settings", "Configurações"], ["sair", "log-out", "Sair"],
    ].map(([k, i, t]) => `<button class="menu-item" data-nav="${k}">${ic(i)}<span>${t}</span></button>`).join("");
    document.getElementById("btnTema").innerHTML = ic("sun");
    document.getElementById("btnSair").innerHTML = ic("log-out");
    document.getElementById("btnConfigMob").innerHTML = ic("settings");
    document.getElementById("btnTema").onclick = () => salvarConfig({ tema: cfgAtual().tema === "claro" ? "escuro" : "claro" }, true);
    document.getElementById("btnSair").onclick = sair;
    document.getElementById("btnConfigMob").onclick = () => navegar(st.tela === "config" ? "inicio" : "config");
    document.getElementById("marcaTopo").onclick = () => navegar("inicio");
    document.querySelectorAll("[data-nav]").forEach((b) => (b.onclick = () => navegar(b.dataset.nav)));
  }
  function navegar(k) {
    if (k === "sair") return sair();
    if (k === "config") { st.tela = "config"; }
    else if (k === "relatorios") { st.tela = "relatorios"; } else if (k === "varredura") {
      st.tela = "inicio";
      if (!st.cel) { desenhar(); return aviso("Conecte um celular para fazer a varredura."); }
      if (!st.apps.length) { desenhar(); return varrer(); }
      st.foco = "varredura"; desenhar();
      document.getElementById("cardApps")?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    } else { st.tela = "inicio"; st.foco = null; }
    desenhar(); window.scrollTo(0, 0);
  }
  function pagina() {
    if (st.tela === "config") return ["config", "Configurações", "Personalize a forma como o Nêmesis analisa e protege o dispositivo."];
    if (st.tela === "relatorio" && st.finalizado) return ["relatorios", "Relatório de limpeza", st.relDaLista ? "Relatório salvo de uma limpeza anterior." : "Confira os resultados desta sessão."];
    if (st.tela === "relatorios") return ["relatorios", "Relatórios", "Relatórios das limpezas finalizadas, guardados na sua conta."];
    if (!st.cel) return ["inicio", "Visão geral", "Conecte um dispositivo para começar a análise de segurança."];
    if (st.tela === "finalizar") return ["varredura", "Finalizar limpeza", "Revise os itens pendentes antes de concluir."];
    const f = {
      flagra: ["Pegar no flagra", "Identifique qual aplicativo estava aberto no momento."],
      cache: ["Limpeza de cache", "Acompanhe o espaço recuperado e os itens em análise."],
      base: ["Base de vírus e APKs", "Verifique ameaças conhecidas e arquivos de instalação."],
      detalhes: ["Detalhes do aplicativo", "Entenda os sinais de risco e as permissões do aplicativo."],
    }[st.foco];
    if (f) return ["varredura", ...f];
    if (st.apps.length) return ["varredura", "Resultado da varredura", "Revise os aplicativos sinalizados antes de tomar uma ação."];
    return ["inicio", "Dispositivo conectado", "Gerencie a segurança e o armazenamento do seu celular."];
  }
  const cab = (icone, titulo, extra = "") => `<div class="cab"><span class="ico-caixa">${ic(icone)}</span><h2>${titulo}</h2>${extra}</div>`;
  const caixa = (tipo, icone, titulo, sub = "", extra = "") => `<div class="caixa-info ci-${tipo}">${ic(icone)}<div><b>${titulo}</b>${sub ? `<small>${sub}</small>` : ""}${extra}</div></div>`;
  const nomeAparelho = () => st.info ? `${(st.info.fabricante || "").replace(/^./, (c) => c.toUpperCase())} ${st.info.modelo}`.trim() : "Celular";
  function telaLogin() {
    document.body.classList.add("deslogado");
    $app.innerHTML = `<div class="login">
      <section class="login-arte">
        <div class="login-marca">${logoHtml()}</div>
        ${orbitaHtml("grande")}
        <div class="login-frase"><h1>Segurança digital <br class="so-pc">sob seu controle.</h1>
          <p><span class="so-pc">Identifique riscos, revise aplicativos e gerencie o espaço do seu celular.</span><span class="so-mob">Identifique riscos e gerencie seu dispositivo.</span></p></div>
      </section>
      <section class="login-lado"><div class="login-caixa">
        <div class="login-marca2 so-pc">${logoHtml()}</div>
        <h2>Bem-vindo ao Nêmesis.</h2><p class="suave">Entre com a mesma conta dos seus outros apps.</p>
        <form id="formLogin">
          <label class="rotulo" for="lgEmail">E-mail</label>
          <div class="campo">${ic("mail")}<input id="lgEmail" name="email" type="email" autocomplete="username" placeholder="Seu e-mail" required></div>
          <label class="rotulo" for="lgSenha">Senha</label>
          <div class="campo">${ic("lock")}<input id="lgSenha" name="senha" type="password" autocomplete="current-password" placeholder="Sua senha" required>
            <button type="button" class="olho" id="btnOlho" aria-label="Mostrar senha">${ic("eye")}</button></div>
          <button class="btn primario largo alto" type="submit">${ic("arrow-right")}Entrar</button>
        </form>
        <p class="login-nota">${ic("lock")}Acesso à sua conta</p>
      </div></section></div>`;
    document.getElementById("btnOlho").onclick = () => {
      const i = document.getElementById("lgSenha"), ver = i.type === "password";
      i.type = ver ? "text" : "password"; document.getElementById("btnOlho").innerHTML = ic(ver ? "eye-off" : "eye");
    };
    document.getElementById("formLogin").onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target, btn = f.querySelector("button[type=submit]"); btn.disabled = true;
      const { error } = await sb.auth.signInWithPassword({ email: f.email.value.trim(), password: f.senha.value });
      if (error) { btn.disabled = false; return aviso("E-mail ou senha incorretos", true); }
      iniciar();
    };
  }
  async function carregarConfiaveis() {
    const r = await sb.from("limpeza_confiaveis").select("pacote");
    checar(r, "carregar os apps confiáveis");
    st.confiaveis = new Set(r.data.map((x) => x.pacote));
  }
  async function carregarHistorico() {
    const r = await sb.from("limpeza_varreduras").select("id,aparelho,android,resumo,criado_em").order("criado_em", { ascending: false }).limit(60);
    checar(r, "carregar o histórico");
    st.historico = r.data;
  }

  // ---------------- celular ----------------
  const sh = async (cmd) => (st.cel ? await st.cel.shell(cmd) : "");
  async function conectar() {
    if (!window.LimpaADB || !window.LimpaADB.suportado) return aviso("Este navegador não tem WebUSB. Use o Chrome ou o Edge.", true);
    st.ocupado = true; st.progresso = { t: "Escolha o celular na janela do navegador…" }; desenhar();
    try {
      const cel = await window.LimpaADB.conectar(() => { st.progresso = { t: "Olhe o celular: toque em “Permitir” na pergunta de depuração USB (marque “Sempre permitir deste computador”)." }; desenhar(); });
      if (!cel) { st.ocupado = false; st.progresso = null; return desenhar(); }
      st.cel = cel;
      cel.desconectado.then(() => { if (st.cel === cel) { st.cel = null; st.info = null; aviso("Celular desconectado", true); desenhar(); } });
      const info = (await sh("getprop ro.product.manufacturer; getprop ro.product.model; getprop ro.build.version.release; getprop ro.build.version.sdk")).trim().split(/\r?\n/);
      st.info = { fabricante: info[0] || "", modelo: info[1] || "", android: info[2] || "", sdk: Number(info[3]) || 0 };
      st.armaz = R.lerArmazenamento(await sh("df -k /data"));
      st.arquivos = null; st.sistema = null; st.finalizado = null; st.tela = "inicio";
      st.inicio = { em: new Date(), livreKb: st.armaz ? st.armaz.livreKb : null, totalApps: null };
      checarSistema().then(desenhar).catch((e) => console.warn("sistema", e));
      st.apps = []; st.marcados = new Set(); st.varreduraId = null; st.acoes = []; st.flagra = null;
      aviso("Celular conectado");
    } catch (e) {
      console.error(e);
      const m = String(e && e.message || e);
      if (m === "OCUPADO") aviso("O celular está ocupado por outro programa. Feche o ADB do computador (adb kill-server) e tente de novo.", true);
      else if (/No device selected|NotFoundError/i.test(m)) { /* cancelou */ }
      else aviso("Não consegui conectar: " + m, true);
    }
    st.ocupado = false; st.progresso = null; desenhar();
  }
  async function desconectar() {
    try { await st.cel.fechar(); } catch (e) { /* já caiu */ }
    st.cel = null; st.info = null; st.apps = []; desenhar();
  }

  // ---------------- varredura ----------------
  async function varrer() {
    if (!st.cel || st.ocupado) return;
    st.ocupado = true;
    const passo = (t, p) => { st.progresso = { t, p }; desenharProgresso(); };
    try {
      passo("Listando os apps instalados…", 5);
      const lista = R.lerPacotes(await sh("pm list packages -f -i -U -3")).filter((a) => PACOTE_OK.test(a.pacote));
      passo("Vendo quais apps têm ícone na tela…", 12);
      const comIcone = R.lerComIcone(await sh("cmd package query-activities --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER 2>/dev/null"));
      const homes = R.lerComIcone(await sh("cmd package query-activities --brief -a android.intent.action.MAIN -c android.intent.category.HOME 2>/dev/null"));
      st.homes = homes;
      passo("Conferindo acessos especiais (acessibilidade, administrador, sobreposição)…", 18);
      st.acessRaw = (await sh("settings get secure enabled_accessibility_services")).trim();
      const ctx = {
        comIcone,
        acessibilidade: R.lerComponentes(st.acessRaw === "null" ? "" : st.acessRaw),
        notificacoes: R.lerComponentes((await sh("settings get secure enabled_notification_listeners")).trim()),
        admins: R.lerAdmins(await sh("dumpsys device_policy 2>/dev/null | grep ComponentInfo")),
        sobrepor: new Set(R.lerListaSimples(await sh("cmd appops query-op --user 0 SYSTEM_ALERT_WINDOW allow 2>/dev/null"))),
        instalarApps: new Set(R.lerListaSimples(await sh("cmd appops query-op --user 0 REQUEST_INSTALL_PACKAGES allow 2>/dev/null"))),
        smsPadrao: (await sh("settings get secure sms_default_application")).trim(),
        confiaveis: st.confiaveis, hoje: new Date().toISOString().slice(0, 10), dumps: {}, config: cfgAtual(),
      };
      st.desativados = new Set(R.lerListaSimples(await sh("pm list packages -d -3")));
      // permissões e datas, em lotes (mostra o progresso)
      const LOTE = 12;
      for (let i = 0; i < lista.length; i += LOTE) {
        const parte = lista.slice(i, i + LOTE).map((a) => a.pacote);
        passo(`Lendo permissões dos apps… ${Math.min(i + LOTE, lista.length)} de ${lista.length}`, 20 + Math.round((75 * i) / Math.max(1, lista.length)));
        const cmd = `for p in ${parte.join(" ")}; do echo "@@PKG $p"; dumpsys package $p | grep -E "firstInstallTime|lastUpdateTime|versionName|granted=true|android.permission.(SYSTEM_ALERT_WINDOW|REQUEST_INSTALL_PACKAGES|QUERY_ALL_PACKAGES)$"; done`;
        Object.assign(ctx.dumps, R.lerDumpsys(await sh(cmd)));
      }
      passo("Avaliando…", 97);
      st.ctx = ctx;
      st.apps = lista.map((a) => ({ ...a, nome: R.nomeAmigavel(a.pacote), desativado: st.desativados.has(a.pacote), ...R.avaliar(a, ctx) }))
        .sort((a, b) => ordemNivel(a.nivel) - ordemNivel(b.nivel) || a.nome.localeCompare(b.nome, "pt-BR"));
      st.marcados = new Set(st.apps.filter((a) => a.preMarcar).map((a) => a.pacote));
      st.filtro = "suspeitos"; st.baseConsultada = null; st.foco = null; st.ultimoCache = null; st.relatorioSalvo = null; st.busca = "";
      if (st.inicio && st.inicio.totalApps === null) { st.inicio.totalApps = st.apps.length; st.inicio.suspeitos = suspeitos().length; }
      await salvarVarredura();
      aviso(`Varredura concluída: ${st.apps.length} apps instalados`);
    } catch (e) { console.error(e); aviso("A varredura parou: " + (e.message || e), true); st.ocupado = false; st.progresso = null; desenhar(); return false; }
    st.ocupado = false; st.progresso = null; desenhar();
    if (!st.emLote) {
      if (cfgAtual().autoBase) await consultarBase();
      if (cfgAtual().autoArquivos) await procurarArquivos();
    }
    return true;
  }
  // ---------------- limpeza completa com um botão ----------------
  async function limpezaCompleta() {
    if (!st.cel || st.ocupado) return;
    if (!confirm("Limpeza completa:\n\n1. Varrer os apps\n2. Consultar a base de vírus\n3. Procurar arquivos APK guardados\n4. Limpar o cache de todos os apps\n\nNada é removido sozinho: no fim você escolhe o que remover ou apagar. Começar?")) return;
    st.emLote = true;
    try {
      if (!(await varrer())) return;
      await consultarBase();
      await procurarArquivos();
      await limparCache();
      const alto = st.apps.filter((a) => a.nivel === "alto").length, med = st.apps.filter((a) => a.nivel === "medio").length;
      const virus = st.apps.filter((a) => a.virus).length + (st.arquivos ? st.arquivos.lista.filter((a) => a.virus).length : 0);
      aviso(`Limpeza completa: ${alto} perigosos, ${med} suspeitos${virus ? `, ${virus} com vírus` : ""}${st.arquivos ? `, ${st.arquivos.lista.length} arquivos APK` : ""}. Agora escolha o que remover.`, alto + virus > 0);
    } finally { st.emLote = false; desenhar(); }
  }
  const ordemNivel = (n) => ({ alto: 0, medio: 1, info: 2, ok: 3, confiavel: 4 }[n] ?? 5);
  const suspeitos = () => st.apps.filter((a) => a.nivel === "alto" || a.nivel === "medio");

  // ---------------- sistema: root, bootloader, atualização ----------------
  async function checarSistema() {
    const props = ["ro.build.tags", "ro.build.type", "ro.debuggable", "ro.boot.verifiedbootstate", "ro.boot.flash.locked", "ro.build.version.security_patch", "ro.product.brand"];
    const out = (await sh(props.map((x) => `getprop ${x}`).join("; ") + "; echo @@SU; ls /system/bin/su /system/xbin/su /sbin/su /su/bin/su /system/sbin/su /vendor/bin/su 2>/dev/null; echo @@MAGISK; pm list packages 2>/dev/null | grep -iE 'magisk|supersu|kingroot|kinguser|topjohnwu|kernelsu|apatch'")).split("@@SU");
    const v = out[0].split(/\r?\n/).map((x) => x.trim());
    const [tags, tipo, debug, boot, travado, patch] = v;
    const [suTxt, magTxt] = (out[1] || "").split("@@MAGISK");
    const su = suTxt.split(/\r?\n/).map((x) => x.trim()).filter((x) => x.startsWith("/"));
    const magisk = (magTxt || "").split(/\r?\n/).map((x) => x.replace("package:", "").trim()).filter(Boolean);
    const itens = [];
    const add = (ok, t, d, grave) => itens.push({ ok, t, d, grave });
    if (su.length || magisk.length) add(false, "Celular com root (acesso total ao sistema)", `Encontrado: ${[...su, ...magisk].join(", ")}. Se não foi você que fez, é sinal grave: um vírus pode ter se instalado no sistema. A saída mais segura é restaurar de fábrica.`, true);
    else add(true, "Sem root", "Não há sinais de acesso total ao sistema.");
    const modificado = /test-keys/.test(tags || "") || /userdebug|eng/.test(tipo || "") || debug === "1";
    if (modificado) add(false, "Sistema não oficial ou modificado", `Assinatura do sistema: ${tags || "?"}, tipo: ${tipo || "?"}. Em aparelho genérico ou de procedência duvidosa, o sistema pode já vir com vírus de fábrica.`, true);
    else add(true, "Sistema oficial do fabricante", "Assinatura do fabricante verificada.");
    if (boot === "orange" || travado === "0") add(false, "Bootloader desbloqueado", "Permite trocar o sistema. Se você não desbloqueou, procure a assistência ou restaure o sistema oficial.");
    else if (boot === "red" || boot === "yellow") add(false, "Verificação do sistema com alerta", `Estado da verificação de inicialização: ${boot}.`);
    else if (boot === "green") add(true, "Inicialização verificada", "O celular verifica o sistema ao iniciar.");
    if (patch && /^\d{4}-\d{2}/.test(patch)) {
      const meses = Math.floor((Date.now() - Date.parse(patch.slice(0, 7) + "-01")) / (30.4 * 864e5));
      if (meses > 12) add(false, `Atualização de segurança antiga (${patch.slice(0, 7).split("-").reverse().join("/")})`, `Há ${meses} meses sem correções. Veja Configurações → Atualização de software.`);
      else add(true, `Atualização de segurança em dia (${patch.slice(0, 7).split("-").reverse().join("/")})`, "");
    }
    st.sistema = itens;
  }
  function sistemaHtml() {
    if (!st.sistema) return "";
    const ruins = st.sistema.filter((x) => !x.ok);
    return `<section class="cartao">
      ${cab("shield-check", "Integridade do sistema", ruins.length ? `<span class="pilula ambar">${ruins.length} ${ruins.length === 1 ? "alerta" : "alertas"}</span>` : `<span class="pilula verde">Tudo certo</span>`)}
      <div class="linhas">${st.sistema.filter((x) => x.ok).map((x) => `<div class="linha">${ic("check", "verde")}<div><b>${esc(x.t)}</b>${x.d ? `<small>${esc(x.d)}</small>` : ""}</div></div>`).join("")}</div>
      ${ruins.map((x) => caixa(x.grave ? "vermelho" : "ambar", "triangle-alert", esc(x.t), esc(x.d))).join("")}
    </section>`;
  }
  // ---------------- arquivos APK guardados (Downloads, WhatsApp, Telegram…) ----------------
  const aspas = (t) => "'" + String(t).replace(/'/g, "'\\''") + "'";
  const pastaAmigavel = (f) => {
    const r = f.replace(/^\/storage\/emulated\/0\//, "").replace(/^\/storage\/[^/]+\//, "Cartão SD/");
    if (/whatsapp/i.test(r)) return "WhatsApp"; if (/telegram/i.test(r)) return "Telegram"; if (/^download/i.test(r)) return "Downloads";
    if (/bluetooth/i.test(r)) return "Bluetooth"; if (/^Cartão SD/.test(r)) return "Cartão SD";
    return r.split("/").slice(0, -1).join("/") || "Armazenamento";
  };
  async function procurarArquivos() {
    if (!st.cel || st.ocupado) return;
    st.ocupado = true; st.progresso = { t: "Procurando arquivos de instalação (APK) no celular…" }; desenhar();
    try {
      const out = await sh(`for d in /storage/emulated/0 $(ls -d /storage/*-* 2>/dev/null); do find "$d" -maxdepth 7 -type f \\( -iname "*.apk" -o -iname "*.apks" -o -iname "*.xapk" -o -iname "*.apkm" \\) -exec stat -c "%s|%Y|%n" {} \\; 2>/dev/null; done | head -300`);
      const lista = [];
      for (const l of out.split(/\r?\n/)) {
        const m = l.match(/^(\d+)\|(\d+)\|(\/storage\/.+)$/);
        if (m && !lista.some((x) => x.caminho === m[3])) lista.push({ caminho: m[3], nome: m[3].split("/").pop(), tamanho: Number(m[1]), data: new Date(Number(m[2]) * 1000), pasta: pastaAmigavel(m[3]) });
      }
      // impressão digital e consulta na base de vírus
      for (let i = 0; i < lista.length; i += 4) {
        st.progresso = { t: `Calculando a impressão digital dos arquivos… ${Math.min(i + 4, lista.length)} de ${lista.length}`, p: Math.round((80 * i) / Math.max(1, lista.length)) }; desenharProgresso();
        const parte = lista.slice(i, i + 4);
        const r = await sh(parte.map((a) => `sha256sum ${aspas(a.caminho)} 2>/dev/null`).join("; "));
        for (const l of r.split(/\r?\n/)) {
          const m = l.trim().match(/^([a-f0-9]{64})\s+(.+)$/);
          if (m) { const a = parte.find((x) => x.caminho === m[2]); if (a) a.hash = m[1]; }
        }
      }
      const hashes = lista.map((a) => a.hash).filter(Boolean);
      let consultou = false;
      if (hashes.length) {
        st.progresso = { t: `Consultando ${hashes.length} arquivos na base de vírus…`, p: 90 }; desenharProgresso();
        try {
          const { data, error } = await sb.functions.invoke("limpeza-malware", { body: { hashes: hashes.slice(0, 150) } });
          if (!error) { consultou = true; lista.forEach((a) => { if (a.hash && data.achados && data.achados[a.hash]) a.virus = data.achados[a.hash]; }); }
        } catch (e) { /* sem base: mostra a lista mesmo assim */ }
      }
      lista.sort((a, b) => (b.virus ? 1 : 0) - (a.virus ? 1 : 0) || b.data - a.data);
      st.arquivos = { lista, consultou, marcados: new Set(lista.map((a) => a.caminho)) }; st.foco = "base";
      const nv = lista.filter((a) => a.virus).length;
      await registrarAcao({ acao: "arquivos", achados: lista.length, virus: nv });
      aviso(lista.length ? `${lista.length} ${lista.length === 1 ? "arquivo APK encontrado" : "arquivos APK encontrados"}${nv ? ` — ${nv} com vírus!` : ""}` : "Nenhum arquivo APK guardado no celular", !!nv);
    } catch (e) { aviso("Não consegui procurar os arquivos: " + (e.message || e), true); }
    st.ocupado = false; st.progresso = null; desenhar();
  }
  async function apagarArquivos() {
    const A = st.arquivos; if (!A) return;
    const alvos = A.lista.filter((a) => A.marcados.has(a.caminho));
    if (!alvos.length || st.ocupado) return;
    if (!confirm(`Apagar ${alvos.length} ${alvos.length === 1 ? "arquivo" : "arquivos"} do celular?\n\n${alvos.slice(0, 12).map((a) => "• " + a.nome).join("\n")}${alvos.length > 12 ? "\n…" : ""}\n\nSão só os arquivos de instalação: apps já instalados não são afetados.`)) return;
    st.ocupado = true;
    let ok = 0;
    for (const a of alvos) {
      try { await sh(`rm -f ${aspas(a.caminho)}`); const ainda = (await sh(`ls ${aspas(a.caminho)} 2>/dev/null`)).trim(); if (!ainda) { ok++; A.lista = A.lista.filter((x) => x !== a); A.marcados.delete(a.caminho); } } catch (e) { /* segue */ }
    }
    await registrarAcao({ acao: "apagar_arquivos", apagados: ok, nomes: alvos.filter((a) => !A.lista.includes(a)).map((a) => a.nome).slice(0, 50) });
    st.ocupado = false;
    aviso(ok === alvos.length ? `${ok} ${ok === 1 ? "arquivo apagado" : "arquivos apagados"}` : `Apaguei ${ok} de ${alvos.length}. Alguns arquivos estão protegidos pelo Android.`, ok !== alvos.length);
    desenhar();
  }
  const tam = (b) => b > 1048576 ? (b / 1048576).toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + " MB" : Math.max(1, Math.round(b / 1024)) + " KB";
  const caminhoCurto = (c) => { const p = c.split("/"); return p.length > 8 ? [...p.slice(0, 6), "…", p[p.length - 2]].join("/") : c; };
  function arquivosHtml() {
    const A = st.arquivos;
    const topo = cab("file-text", "Arquivos de instalação (APK)");
    if (!A) return `<section class="cartao">${topo}<p class="nota">Procure arquivos APK guardados de downloads ou mensagens. Apague apenas os que não reconhecer.</p>
      <button class="btn largo" id="btnArquivos" ${st.ocupado ? "disabled" : ""}>${ic("scan-line")}Procurar arquivos APK</button></section>`;
    const nv = A.lista.filter((a) => a.virus).length, n = A.marcados.size;
    if (!A.lista.length) return `<section class="cartao">${topo}${caixa("verde", "circle-check", "Nenhum arquivo APK guardado no celular")}
      <button class="btn largo" id="btnArquivos" ${st.ocupado ? "disabled" : ""}>${ic("rotate-ccw")}Procurar de novo</button></section>`;
    return `<section class="cartao">${topo}
      <p class="resumo-arq ${nv ? "vermelho" : ""}">${A.lista.length} ${A.lista.length === 1 ? "arquivo encontrado" : "arquivos encontrados"}${A.consultou ? (nv ? ` · ${nv} com vírus conhecido` : " · nenhum na base de vírus") : " · base de vírus indisponível agora"}</p>
      <div class="linhas">${A.lista.map((a) => `<label class="linha arq">
        <span class="chk"><input type="checkbox" data-arq="${esc(a.caminho)}" ${A.marcados.has(a.caminho) ? "checked" : ""} aria-label="Selecionar ${esc(a.nome)}"><i>${ic("check")}</i></span>
        ${a.virus ? ic("triangle-alert", "vermelho") : ic("file-text", "suave")}
        <div><b>${esc(a.nome)}${a.virus ? ` &nbsp;·&nbsp; Vírus: ${esc(a.virus.assinatura || "conhecido")}` : ""}</b>
          <small>${esc(a.pasta)} · ${tam(a.tamanho)} · ${a.data.toLocaleDateString("pt-BR")}</small><small>${esc(caminhoCurto(a.caminho))}</small></div></label>`).join("")}</div>
      <div class="barra-sel"><b>${n} ${n === 1 ? "selecionado" : "selecionados"}</b><div class="dir">
        <button class="btn pequeno" id="btnArquivos" ${st.ocupado ? "disabled" : ""}>Procurar de novo</button>
        <button class="btn pequeno perigo" id="btnApagarArq" ${!n || st.ocupado ? "disabled" : ""}>${ic("trash-2")}Apagar</button></div></div>
    </section>`;
  }
  async function chaveAparelho() {
    const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("limpa:" + st.cel.serial));
    return [...new Uint8Array(b)].slice(0, 8).map((x) => x.toString(16).padStart(2, "0")).join("");
  }
  function resumoAtual() {
    const s = suspeitos();
    return {
      total: st.apps.length, alto: s.filter((a) => a.nivel === "alto").length, medio: s.filter((a) => a.nivel === "medio").length,
      livre_kb: st.armaz ? st.armaz.livreKb : null,
      suspeitos: s.slice(0, 150).map((a) => ({ p: a.pacote, n: a.nivel, m: a.motivos.map((x) => x.t).slice(0, 6), v: a.virus ? a.virus.assinatura || "sim" : undefined })),
      acoes: st.acoes.slice(-200),
      relatorio: st.relatorioSalvo || undefined,
    };
  }
  async function salvarVarredura() {
    try {
      const dados = { aparelho: `${st.info.fabricante} ${st.info.modelo}`.trim().slice(0, 120), android: String(st.info.android).slice(0, 20), chave: await chaveAparelho(), resumo: resumoAtual() };
      const r = await sb.from("limpeza_varreduras").insert(dados).select("id"); checar(r, "salvar a varredura");
      st.varreduraId = r.data[0].id;
      carregarHistorico().then(desenharHistorico).catch(() => {});
    } catch (e) { /* aviso já mostrado; a varredura continua valendo na tela */ }
  }
  async function registrarAcao(a) {
    st.acoes.push({ ...a, em: new Date().toISOString() });
    if (!st.varreduraId) return;
    try {
      checar(await sb.from("limpeza_varreduras").update({ resumo: resumoAtual() }).eq("id", st.varreduraId), "salvar o histórico");
      carregarHistorico().then(desenharHistorico).catch(() => {});
    } catch (e) { /* segue */ }
  }

  // ---------------- ações ----------------
  async function limparCache() {
    if (!st.cel || st.ocupado) return;
    st.ocupado = true; st.progresso = { t: "Preparando a limpeza do cache…", p: 0 }; desenhar();
    let chave = "limpa_tempo_cache";
    try { chave += ":" + (await chaveAparelho()); } catch (e) { /* sem chave do aparelho */ }
    // o Android limpa tudo num comando só e não diz quanto falta: a barra usa o tempo da última vez neste celular
    let previsto = 40;
    try { previsto = Math.max(8, Math.min(300, Number(localStorage.getItem(chave)) || 40)); } catch (e) { /* sem armazenamento */ }
    const inicio = Date.now();
    let antes = null, liberadoAgora = 0, terminou = false;
    try {
      antes = R.lerArmazenamento(await sh("df -k /data"));
      const limpeza = sh("pm trim-caches 999999999999").finally(() => { terminou = true; });
      // enquanto limpa, mede o espaço liberado (segunda conexão com o celular) e anda a barra
      while (!terminou) {
        await Promise.race([limpeza.catch(() => {}), new Promise((r) => setTimeout(r, 1500))]);
        if (terminou) break;
        try { const agora = R.lerArmazenamento(await sh("df -k /data")); if (agora && antes) liberadoAgora = Math.max(0, agora.livreKb - antes.livreKb); } catch (e) { /* segue */ }
        const seg = (Date.now() - inicio) / 1000;
        const p = Math.min(95, Math.round((seg / previsto) * 90));
        const resta = Math.max(0, Math.round(previsto - seg));
        st.progresso = { t: `Limpando o cache de todos os apps… ${liberadoAgora > 1024 ? mb(liberadoAgora) + " liberados até agora · " : ""}${resta > 0 ? `faltam uns ${resta < 60 ? resta + " s" : Math.ceil(resta / 60) + " min"}` : "quase lá"}`, p };
        desenharProgresso();
      }
      await limpeza;
      const seg = Math.round((Date.now() - inicio) / 1000);
      try { localStorage.setItem(chave, String(seg)); } catch (e) { /* sem armazenamento */ }
      st.progresso = { t: "Conferindo o espaço liberado…", p: 100 }; desenharProgresso();
      const depois = R.lerArmazenamento(await sh("df -k /data"));
      st.armaz = depois;
      const liberado = antes && depois ? Math.max(0, depois.livreKb - antes.livreKb) : 0;
      await registrarAcao({ acao: "cache", liberado_kb: liberado, segundos: seg });
      st.ultimoCache = { liberado }; st.foco = "cache";
      aviso(liberado > 1024 ? `Cache limpo em ${seg} s: ${mb(liberado)} liberados` : `Cache limpo em ${seg} s (não havia muito acumulado)`);
    } catch (e) { aviso("Não consegui limpar o cache: " + (e.message || e), true); }
    st.ocupado = false; st.progresso = null; desenhar();
  }
  async function tirarAcessos(p) {
    // tira acessibilidade e sobreposição antes de mexer no app (assim ele não consegue se proteger)
    if (st.acessRaw && st.acessRaw !== "null" && st.acessRaw.includes(p + "/")) {
      const resto = st.acessRaw.split(":").filter((c) => c && !c.startsWith(p + "/")).join(":");
      await sh(resto ? `settings put secure enabled_accessibility_services '${resto.replace(/'/g, "")}'` : "settings delete secure enabled_accessibility_services");
      st.acessRaw = resto;
    }
    await sh(`cmd appops set ${p} SYSTEM_ALERT_WINDOW deny 2>/dev/null; cmd appops set ${p} REQUEST_INSTALL_PACKAGES deny 2>/dev/null; am force-stop ${p}`);
  }
  async function agir(tipo) {
    const alvos = st.apps.filter((a) => st.marcados.has(a.pacote));
    if (!alvos.length || st.ocupado) return;
    const verbo = tipo === "remover" ? "Remover" : "Desativar";
    const extra = tipo === "remover" ? "Os apps e os dados deles serão apagados do celular. Não dá para desfazer (só instalando de novo)." : "Os apps param de funcionar e somem da tela, mas dá para reativar depois.";
    if (!confirm(`${verbo} ${alvos.length} ${alvos.length === 1 ? "app" : "apps"}?\n\n${alvos.slice(0, 12).map((a) => "• " + a.nome + " (" + a.pacote + ")").join("\n")}${alvos.length > 12 ? "\n…" : ""}\n\n${extra}`)) return;
    st.ocupado = true;
    const res = { ok: [], admin: [], falha: [] };
    for (let i = 0; i < alvos.length; i++) {
      const a = alvos[i], p = a.pacote;
      if (!PACOTE_OK.test(p)) continue;
      st.progresso = { t: `${verbo === "Remover" ? "Removendo" : "Desativando"} ${a.nome}… (${i + 1} de ${alvos.length})`, p: Math.round((100 * i) / alvos.length) }; desenharProgresso();
      try {
        await tirarAcessos(p);
        let out = tipo === "remover" ? await sh(`pm uninstall ${p}`) : await sh(`pm disable-user --user 0 ${p}`);
        let ok = tipo === "remover" ? /Success/i.test(out) : /disabled/i.test(out);
        if (!ok && tipo === "remover" && !/DEVICE_POLICY|device admin/i.test(out)) { out = await sh(`pm uninstall --user 0 ${p}`); ok = /Success/i.test(out); }
        if (ok) {
          res.ok.push(a);
          if (tipo === "remover") { st.apps = st.apps.filter((x) => x.pacote !== p); }
          else { a.desativado = true; st.desativados.add(p); }
          st.marcados.delete(p);
          await registrarAcao({ acao: tipo, p, nome: a.nome, nivel: a.nivel, virus: a.virus ? a.virus.assinatura || "sim" : undefined });
        } else if (/DEVICE_POLICY|device admin|DeviceAdmin/i.test(out) || a.admin) res.admin.push(a);
        else res.falha.push({ a, out: out.trim().slice(0, 120) });
      } catch (e) { res.falha.push({ a, out: String(e.message || e) }); }
    }
    st.ocupado = false; st.progresso = null; st.resultado = { tipo, ...res };
    desenhar();
  }
  async function reativar(p) {
    if (!PACOTE_OK.test(p)) return;
    const out = await sh(`pm enable ${p}`);
    if (/enabled/i.test(out)) {
      const a = st.apps.find((x) => x.pacote === p); if (a) a.desativado = false;
      st.desativados.delete(p); await registrarAcao({ acao: "reativar", p }); aviso("App reativado"); desenhar();
    } else aviso("Não consegui reativar: " + out.trim().slice(0, 100), true);
  }
  async function abrirAdmins() {
    // abre no celular a tela onde se tira o "administrador do dispositivo" (o nome muda entre marcas)
    const out = await sh("am start -n com.android.settings/.DeviceAdminSettings 2>&1 || true");
    if (/Error|does not exist|unable/i.test(out)) await sh("am start -a android.settings.SECURITY_SETTINGS");
    aviso("Abri a tela no celular: desmarque o app em “Apps de administração do dispositivo” e depois remova de novo.");
  }
  async function alternarConfio(p) {
    if (!PACOTE_OK.test(p)) return;
    try {
      if (st.confiaveis.has(p)) { checar(await sb.from("limpeza_confiaveis").delete().eq("pacote", p), "salvar"); st.confiaveis.delete(p); }
      else { checar(await sb.from("limpeza_confiaveis").insert({ pacote: p }), "salvar"); st.confiaveis.add(p); st.marcados.delete(p); }
      if (st.ctx) st.apps = st.apps.map((a) => a.pacote === p ? { ...a, ...R.avaliar(a, { ...st.ctx, config: cfgAtual(), confiaveis: st.confiaveis }) } : a);
      desenhar();
    } catch (e) { /* aviso */ }
  }
  async function pegarNoFlagra() {
    if (!st.cel || st.ocupado) return;
    try {
      const txt = await sh(`dumpsys window 2>/dev/null | grep -E "mCurrentFocus|mFocusedApp"; dumpsys activity activities 2>/dev/null | grep -E "ResumedActivity" | head -3; dumpsys activity recents 2>/dev/null | grep -E "realActivity" | head -6`);
      const pacs = R.lerFoco(txt).filter((p) => !st.homes.has(p) && p !== "com.android.systemui");
      st.flagra = { em: new Date(), pacs }; st.foco = "flagra";
      desenhar();
      document.getElementById("cardFlagra")?.scrollIntoView({ behavior: "smooth", block: "center" });
    } catch (e) { aviso("Não consegui ler a tela: " + (e.message || e), true); }
  }

  // ---------------- tela ----------------
  const aplicarLarguras = (raiz) => raiz.querySelectorAll("[data-w]").forEach((i) => (i.style.width = Math.max(0, Math.min(100, Number(i.dataset.w) || 0)) + "%"));
  function desenharProgresso() {
    const el = document.getElementById("progresso");
    if (!el) return desenhar();
    el.innerHTML = progressoHtml();
    aplicarLarguras(el);
  }
  const progressoHtml = () => st.progresso ? `<div class="progresso">${ic("loader", "gira")}<span>${esc(st.progresso.t)}</span>
      ${st.progresso.p !== undefined ? `<div class="barra"><i data-w="${st.progresso.p}"></i></div>` : ""}</div>` : "";
  // ---------------- histórico: limpeza automática ----------------
  async function limparHistoricoAntigo() {
    const d = Number(cfgAtual().historicoDias) || 0;
    if (!d) return;
    try { await sb.from("limpeza_varreduras").delete().lt("criado_em", new Date(Date.now() - d * 864e5).toISOString()); } catch (e) { /* segue */ }
  }
  async function apagarHistorico() {
    if (!confirm("Apagar todo o histórico de varreduras? Não dá para desfazer.")) return;
    try { checar(await sb.from("limpeza_varreduras").delete().gte("id", 0), "apagar o histórico"); st.historico = []; aviso("Histórico apagado"); desenhar(); } catch (e) { /* aviso */ }
  }

  // ---------------- finalizar ----------------
  async function finalizar() {
    if (!st.cel || st.ocupado) return;
    const des = document.getElementById("finDepuracao"), reb = document.getElementById("finReiniciar");
    const desligar = des ? des.checked : true, reiniciar = reb ? reb.checked : false;
    // o relatório é montado antes, porque depois a conexão cai
    try { st.armaz = R.lerArmazenamento(await sh("df -k /data")) || st.armaz; } catch (e) { /* segue */ }
    st.finalizado = montarRelatorio();
    st.relatorioSalvo = st.finalizado; st.relDaLista = false;
    // guarda o relatório junto com a varredura (cria uma se ainda não houver)
    if (!st.varreduraId) await salvarVarredura();
    await registrarAcao({ acao: "finalizar", desligou_depuracao: desligar, reiniciou: reiniciar });
    const cmd = [desligar ? "settings put global adb_enabled 0" : "", reiniciar ? "svc power reboot || reboot" : ""].filter(Boolean).join("; ");
    if (cmd) {
      try { await Promise.race([sh(cmd), new Promise((r) => setTimeout(r, 2500))]); } catch (e) { /* a conexão cai mesmo */ }
      try { await st.cel.fechar(); } catch (e) { /* já caiu */ }
      st.cel = null; st.info = null;
    }
    st.tela = "relatorio"; desenhar(); window.scrollTo(0, 0);
    aviso(desligar ? "Depuração USB desligada no celular. Pode tirar o cabo." : "Relatório pronto");
  }
  function montarRelatorio() {
    const ac = st.acoes;
    const cache = ac.filter((x) => x.acao === "cache").reduce((t, x) => t + (x.liberado_kb || 0), 0);
    return {
      em: new Date(), aparelho: nomeAparelho(), android: st.info.android,
      livreAntes: st.inicio && st.inicio.livreKb, livreDepois: st.armaz && st.armaz.livreKb, totalKb: st.armaz && st.armaz.totalKb,
      totalApps: st.inicio && st.inicio.totalApps, suspeitos: st.inicio && st.inicio.suspeitos,
      removidos: ac.filter((x) => x.acao === "remover"), desativados: ac.filter((x) => x.acao === "desativar"),
      virusApps: [...ac.filter((x) => (x.acao === "remover" || x.acao === "desativar") && x.virus).map((x) => ({ nome: x.nome || x.p, p: x.p, v: x.virus, feito: x.acao === "remover" ? "removido" : "desativado" })),
        ...st.apps.filter((a) => a.virus && !ac.some((x) => x.p === a.pacote && (x.acao === "remover" || x.acao === "desativar"))).map((a) => ({ nome: a.nome, p: a.pacote, v: a.virus.assinatura, feito: "ficou no celular" }))],
      baseConsultada: ac.some((x) => x.acao === "base"),
      arquivosApagados: ac.filter((x) => x.acao === "apagar_arquivos").flatMap((x) => x.nomes || []),
      cacheKb: cache, limpouCache: ac.some((x) => x.acao === "cache"),
      sistema: (st.sistema || []).filter((x) => !x.ok).map((x) => x.t),
      restantes: st.apps.filter((a) => a.nivel === "alto" || a.nivel === "medio").map((a) => ({ nome: a.nome, p: a.pacote, n: a.nivel })),
    };
  }
  function finalizarHtml() {
    return `<section class="cartao" id="cardFinalizar">
      ${cab("check", "Finalizar a limpeza")}
      <label class="linha-chave"><div><b>Desligar a Depuração USB</b><small>Desative o acesso pelo cabo por segurança.</small></div><input type="checkbox" class="chave" id="finDepuracao" checked></label>
      <label class="linha-chave"><div><b>Reiniciar o celular</b><small>Conclui o fechamento dos apps removidos ou desativados.</small></div><input type="checkbox" class="chave" id="finReiniciar" checked></label>
      <div class="linha-botoes"><button class="btn" id="btnCancelarFin">Voltar</button><button class="btn primario cresce" id="btnConfirmarFin">${ic("check")}Finalizar e ver relatório</button></div>
    </section>`;
  }
  function relatorioHtml() {
    const r = st.finalizado; if (!r) return "";
    const lib = r.livreAntes && r.livreDepois ? Math.max(0, r.livreDepois - r.livreAntes) : 0;
    const feitos = [...r.removidos.map((x) => ({ ...x, f: "removido" })), ...r.desativados.map((x) => ({ ...x, f: "desativado" }))];
    const pend = r.restantes;
    const n = (v) => (v === null || v === undefined ? "—" : v);
    return `<section class="cartao">
        ${cab("smartphone", esc(r.aparelho))}
        <p class="suave sub-cab">Android ${esc(r.android)} · ${r.em.toLocaleString("pt-BR", { dateStyle: "long", timeStyle: "short" }).replace(" às ", ", ")}</p>
        <div class="kpis">
          <div class="kpi"><b>${feitos.length}</b><small>Apps removidos/desativados</small></div>
          <div class="kpi"><b class="${r.virusApps.length ? "vermelho" : ""}">${r.virusApps.length}</b><small>${r.virusApps.length === 1 ? "Vírus conhecido" : "Vírus conhecidos"}</small></div>
          <div class="kpi"><b class="verde">${lib > 1024 ? mb(lib) : "0 MB"}</b><small>Espaço liberado</small></div>
        </div>
      </section>
      <section class="cartao">
        ${cab("scan-line", "Antes e depois")}
        <table class="tabela"><thead><tr><th>Indicador</th><th>Antes</th><th>Depois</th></tr></thead><tbody>
          <tr><td>Espaço livre</td><td>${r.livreAntes ? gb(r.livreAntes) : "—"}</td><td class="verde">${r.livreDepois ? gb(r.livreDepois) : "—"}</td></tr>
          <tr><td>Apps instalados</td><td>${n(r.totalApps)}</td><td class="verde">${r.totalApps !== null && r.totalApps !== undefined ? r.totalApps - r.removidos.length : "—"}</td></tr>
          <tr><td>Apps perigosos / suspeitos</td><td>${n(r.suspeitos)}</td><td class="verde">${pend.length}</td></tr>
        </tbody></table>
      </section>
      <section class="cartao">
        ${cab("check", "Ações realizadas")}
        <div class="linhas">${feitos.map((x) => `<div class="linha">${ic("check", "verde")}<div><b>${esc(x.nome || x.p)}</b><small>${esc(x.p)}${x.virus ? ` · vírus ${esc(x.virus)}` : ""} · ${x.f}</small></div></div>`).join("")}</div>
        <p class="resumo-linhas">${!r.removidos.length ? "Apps removidos: nenhum.<br>" : ""}${!r.desativados.length ? "Apps desativados: nenhum.<br>" : ""}
          Arquivos de instalação (APK) apagados: ${r.arquivosApagados.length ? esc(r.arquivosApagados.join(", ")) : "nenhum"}.<br>
          Base de vírus: ${r.baseConsultada ? (r.virusApps.length ? `${r.virusApps.length} encontrado(s)` : "consultada, nenhum vírus conhecido") : "não consultada"}.<br>
          Cache: ${r.limpouCache ? (r.cacheKb > 1024 ? `${mb(r.cacheKb)} liberados` : "limpo") : "não foi limpo"}.</p>
      </section>
      <section class="cartao">
        ${cab("triangle-alert", "Atenção necessária")}
        ${r.sistema.map((t) => caixa("ambar", "triangle-alert", esc(t), "Verifique se há atualizações de software disponíveis.")).join("")}
        <div class="linhas">${pend.map((x) => `<div class="linha">${ic("triangle-alert", "vermelho")}<div><b>${esc(x.nome)}</b><small>${esc(x.p)} · permanece no celular</small></div></div>`).join("")}
          ${r.virusApps.filter((v) => v.feito === "ficou no celular").length ? "" : ""}</div>
        ${!r.sistema.length && !pend.length ? caixa("verde", "circle-check", "Nada pendente", "Todos os itens marcados foram tratados.") : ""}
        <p class="resumo-linhas">Instale apps apenas pela loja oficial e mantenha o celular atualizado.</p>
      </section>
      <div class="linha-botoes nao-imprimir"><button class="btn" id="btnVoltarRel">Voltar</button><button class="btn primario cresce" id="btnImprimir">${ic("printer")}Imprimir / salvar PDF</button></div>
      <div class="so-impressao imp-rodape">${logoHtml()}</div>`;
  }
  // ---------------- configurações ----------------
  function configHtml() {
    const c = cfgAtual();
    const cats = [["limpeza", "Limpeza, acelerador e bateria"], ["antivirus", "Antivírus"], ["lanterna", "Lanterna"], ["qr", "Leitor de QR Code"], ["pdf", "Leitor de PDF"], ["propaganda", "Papel de parede, VPN e temas"]];
    const seg = (nome, ops, atual) => `<div class="seg c${ops.length}">${ops.map(([v, t]) => `<button data-cfg="${nome}" data-v="${v}" class="${String(atual) === String(v) ? "ativo" : ""}">${t}</button>`).join("")}</div>`;
    const chave = (nome, t, on) => `<label class="linha-chave"><div><b>${t}</b></div><input type="checkbox" class="chave" data-chk="${nome}" ${on ? "checked" : ""}></label>`;
    const conf = [...st.confiaveis].sort();
    const rigorTxt = { rigoroso: "Também sinaliza apps da loja com permissões sensíveis e qualquer app instalado fora da loja.", equilibrado: "Analisa categorias comuns de propaganda e sinais fortes de risco.", perigosos: "Mostra apenas sinais fortes: clones, vírus conhecidos e apps escondidos de fora da loja." }[c.rigor];
    return `
      <section class="cartao">${cab("scan-line", "Rigor da varredura")}
        ${seg("rigor", [["rigoroso", "Rigoroso"], ["equilibrado", "Equilibrado"], ["perigosos", "Só perigosos"]], c.rigor)}
        <p class="nota">${rigorTxt}</p></section>
      <section class="cartao">${cab("triangle-alert", "Categorias suspeitas")}
        <div class="chaves">${cats.map(([k, t]) => chave("cat:" + k, t, c.categorias[k] !== false)).join("")}</div></section>
      <section class="cartao">${cab("shield-check", "Meus apps confiáveis")}
        ${conf.length ? `<div class="lista-simples">${conf.map((p) => `<div><span>${esc(p)}</span><button class="btn pequeno" data-tirar-confio="${esc(p)}">${ic("x")}Tirar</button></div>`).join("")}</div>`
          : `<p class="nota">Nenhum app adicionado. Toque em “Confio” na lista para excluí-lo das próximas varreduras.</p>`}</section>
      <section class="cartao">${cab("shield-check", "Empresas confiáveis extras")}
        <p class="nota">Informe o nome do pacote ou prefixo de uma empresa confiável.</p>
        <form id="formExtra" class="linha-campo"><input id="inpExtra" placeholder="ex: br.com.minhaempresa" maxlength="120" autocomplete="off"><button class="btn primario" type="submit">Adicionar</button></form>
        ${c.extras.length ? `<div class="lista-simples">${c.extras.map((p, i) => `<div><span>${esc(p)}</span><button class="btn pequeno" data-tirar-extra="${i}">${ic("x")}Tirar</button></div>`).join("")}</div>` : ""}</section>
      <section class="cartao">${cab("sparkle", "Automação")}
        <div class="chaves">${chave("autoBase", "Consultar a base de vírus após varrer", c.autoBase)}${chave("autoArquivos", "Procurar arquivos APK após varrer", c.autoArquivos)}</div>
        <p class="rotulo">Ação em destaque na lista</p>
        ${seg("acaoPadrao", [["desativar", "Desativar (reversível)"], ["remover", "Remover"]], c.acaoPadrao)}
        <p class="nota">A limpeza completa reúne todas as verificações e permite escolher o que remover.</p></section>
      <section class="cartao">${cab("history", "Histórico")}
        <p class="rotulo">Guardar as varreduras por</p>
        ${seg("historicoDias", [[0, "Sempre"], [30, "30 dias"], [90, "90 dias"], [180, "6 meses"]], c.historicoDias)}
        <button class="btn perigo" id="btnApagarHist">${ic("trash-2")}Apagar todo o histórico</button></section>
      <section class="cartao">${cab("eye", "Aparência")}
        ${seg("tema", [["escuro", "Escuro"], ["claro", "Claro"]], c.tema)}</section>`;
  }
  function ligarConfig() {
    const on = (id, fn) => { const el = document.getElementById(id); if (el) el.onclick = fn; };
    on("btnApagarHist", apagarHistorico);
    $app.querySelectorAll("[data-cfg]").forEach((b) => (b.onclick = async () => {
      const k = b.dataset.cfg, v = k === "historicoDias" ? Number(b.dataset.v) : b.dataset.v;
      await salvarConfig({ [k]: v }); if (k === "historicoDias") await limparHistoricoAntigo(); desenhar();
    }));
    $app.querySelectorAll("[data-chk]").forEach((cx) => (cx.onchange = async () => {
      const k = cx.dataset.chk;
      if (k.startsWith("cat:")) await salvarConfig({ categorias: { ...cfgAtual().categorias, [k.slice(4)]: cx.checked } });
      else await salvarConfig({ [k]: cx.checked });
      desenhar();
    }));
    $app.querySelectorAll("[data-tirar-confio]").forEach((b) => (b.onclick = () => alternarConfio(b.dataset.tirarConfio)));
    $app.querySelectorAll("[data-tirar-extra]").forEach((b) => (b.onclick = async () => {
      const e = cfgAtual().extras.slice(); e.splice(Number(b.dataset.tirarExtra), 1); await salvarConfig({ extras: e }); desenhar();
    }));
    const f = document.getElementById("formExtra");
    if (f) f.onsubmit = async (ev) => {
      ev.preventDefault();
      const v = document.getElementById("inpExtra").value.trim().toLowerCase().replace(/\.+$/, "");
      if (!/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/.test(v)) return aviso("Digite um nome de pacote, ex: com.minhaempresa", true);
      if (cfgAtual().extras.includes(v)) return aviso("Já está na lista");
      await salvarConfig({ extras: [...cfgAtual().extras, v].slice(0, 100) }); desenhar();
    };
  }
  // ---------------- relatórios salvos ----------------
  const comRelatorio = () => st.historico.filter((h) => h.resumo && h.resumo.relatorio);
  function abrirRelatorioSalvo(id) {
    const h = st.historico.find((x) => String(x.id) === String(id));
    if (!h || !h.resumo || !h.resumo.relatorio) return aviso("Esse relatório não está mais guardado.", true);
    const r = h.resumo.relatorio;
    st.finalizado = { ...r, em: new Date(r.em || h.criado_em) };
    st.tela = "relatorio"; st.relDaLista = true; desenhar(); window.scrollTo(0, 0);
  }
  function relatoriosHtml() {
    const lista = comRelatorio(), dias = Number(cfgAtual().historicoDias) || 0;
    const prazo = dias ? `Ficam guardados por ${dias === 180 ? "6 meses" : dias + " dias"} e depois são apagados sozinhos (mude em Configurações → Histórico).` : "Ficam guardados até você apagar o histórico (o prazo pode ser mudado em Configurações → Histórico).";
    return `<section class="cartao">${cab("file-text", "Relatórios salvos")}
      <p class="nota">${prazo}</p>
      ${lista.length ? `<div class="linhas">${lista.map((h) => {
        const r = h.resumo.relatorio, d = new Date(r.em || h.criado_em);
        const feitos = (r.removidos || []).length + (r.desativados || []).length;
        const partes = [`${feitos} ${feitos === 1 ? "app tratado" : "apps tratados"}`];
        if ((r.virusApps || []).length) partes.push(`${r.virusApps.length} com vírus`);
        if (r.cacheKb > 1024) partes.push(`${mb(r.cacheKb)} de cache`);
        if ((r.restantes || []).length) partes.push(`${r.restantes.length} ${r.restantes.length === 1 ? "pendente" : "pendentes"}`);
        return `<div class="linha rel-linha">${ic("file-text", "suave")}<div><b>${esc(r.aparelho || h.aparelho || "Celular")}</b>
          <small>${d.toLocaleDateString("pt-BR")} · ${d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })} · Android ${esc(r.android || h.android || "")}</small>
          <small>${partes.join(" · ")}</small></div>
          <button class="mini" data-rel="${esc(h.id)}">${ic("eye")}Abrir</button></div>`;
      }).join("")}</div>`
      : `<p class="nota">Nenhum relatório salvo ainda. Eles aparecem aqui depois de “Finalizar e gerar relatório”.</p>`}</section>`;
  }
  function ligarRelatorios() {
    $app.querySelectorAll("[data-rel]").forEach((b) => (b.onclick = () => abrirRelatorioSalvo(b.dataset.rel)));
  }

  function voltarMob() {
    if (st.tela === "relatorio" && st.relDaLista) st.tela = "relatorios"; else st.tela = "inicio";
    desenhar(); window.scrollTo(0, 0);
  }
  function desenhar() {
    if (!st.user) return;
    desenharTela();
    const v = document.getElementById("btnVoltarMob"); if (v) v.onclick = voltarMob;
  }
  function desenharTela() {
    const [nav, titulo, sub] = pagina();
    document.querySelectorAll("[data-nav]").forEach((b) => b.classList.toggle("ativo", b.dataset.nav === nav));
    document.getElementById("migalha").innerHTML = `<span>Nêmesis</span><i>/</i><span>${titulo}</span>`;
    document.title = `${titulo} · Nêmesis`;
    const podeVoltar = ["config", "relatorios", "relatorio"].includes(st.tela);
    const topo = `<div class="pag-cab">${podeVoltar ? `<button type="button" class="voltar-mob nao-imprimir" id="btnVoltarMob">${ic("chevron-left")}Voltar</button>` : ""}<div class="so-impressao imp-marca">${logoHtml()}</div><h1>${titulo}</h1><p>${sub}</p></div>`;
    if (st.tela === "config") { $app.innerHTML = topo + `<div class="usuario usuario-mob so-mob-bloco">${document.getElementById("usuario").innerHTML}</div>` + configHtml(); ligarConfig(); return; }
    if (st.tela === "relatorios") { $app.innerHTML = topo + relatoriosHtml(); ligarRelatorios(); return; }
    if (st.tela === "relatorio" && st.finalizado) {
      $app.innerHTML = topo + relatorioHtml();
      document.getElementById("btnImprimir").onclick = () => window.print();
      document.getElementById("btnVoltarRel").onclick = () => { st.tela = st.relDaLista ? "relatorios" : "inicio"; desenhar(); window.scrollTo(0, 0); };
      return;
    }
    const semUsb = !(window.LimpaADB && window.LimpaADB.suportado);
    const ch = (t) => `<span class="seta">${ic("chevron-right")}</span>${t}`;
    $app.innerHTML = topo + (!st.cel ? `
      <section class="hero">
        <div class="hero-txt">
          <span class="kicker">Aguardando conexão</span>
          <h2>Seu celular. <br class="so-pc">Seu controle.</h2>
          <p><span class="so-pc">Analise aplicativos, identifique possíveis ameaças e recupere espaço no dispositivo.</span><span class="so-mob">Analise aplicativos, identifique ameaças e recupere espaço.</span></p>
          ${semUsb ? caixa("ambar", "triangle-alert", "Este navegador não consegue usar o cabo USB", "Abra o Nêmesis no Chrome ou no Edge (no PC ou no Android).") : ""}
          <button class="btn primario hero-btn" id="btnConectar" ${semUsb || st.ocupado ? "disabled" : ""}>${ic("plug")}Conectar celular</button>
          <div id="progresso">${progressoHtml()}</div>
        </div>
        ${orbitaHtml("media")}
      </section>
      <section class="cartao">
        ${cab("smartphone", "Como conectar seu celular")}
        <ol class="passos">
          <li><span class="num">01</span><span>No celular, abra Configurações ${ch("Sobre o telefone")} ${ch("Informações do software")} e toque 7 vezes em Número da versão.</span></li>
          <li><span class="num">02</span><span>Em Configurações ${ch("Opções do desenvolvedor")}, ative a Depuração USB.</span></li>
          <li><span class="num">03</span><span>Conecte o cabo USB ao PC ou use um adaptador OTG em outro celular. Mantenha a tela desbloqueada.</span></li>
          <li><span class="num">04</span><span>Toque em Conectar celular, escolha o aparelho e, no celular, toque em Permitir.</span></li>
        </ol>
        ${caixa("roxo", "triangle-alert", "Conexão via USB", "No Windows, feche programas que usam o celular (ADB, Android Studio ou Samsung Smart Switch). Um celular não pode analisar a si mesmo.")}
      </section>
      ${st.finalizado ? `<button class="btn largo cartao-btn" id="btnVerRelatorio">${ic("history")}Ver relatório da última limpeza</button>` : ""}` : `
      <section class="cartao">
        ${cab("smartphone", "Dispositivo conectado")}
        <div class="aparelho"><span class="ap-ico">${ic("smartphone")}</span><div><b>${esc(nomeAparelho())}</b><small class="verde">Android ${esc(st.info.android)} · USB conectado</small></div></div>
        ${st.armaz ? `<div class="armaz"><b>Armazenamento</b><small>${gb(st.armaz.livreKb)} livres de ${gb(st.armaz.totalKb)}</small><div class="barra"><i data-w="${Math.round(100 * st.armaz.usadoKb / st.armaz.totalKb)}"></i></div></div>` : ""}
        <button class="btn primario largo alto" id="btnCompleta" ${st.ocupado ? "disabled" : ""}>${ic("sparkle")}Limpeza completa</button>
        <div class="grade3">
          <button class="btn" id="btnVarrer" ${st.ocupado ? "disabled" : ""}>${ic("scan-line")}${st.apps.length ? "Varrer de novo" : "Só varrer"}</button>
          <button class="btn" id="btnCache" ${st.ocupado ? "disabled" : ""}>${ic("sparkle")}Limpar cache</button>
          <button class="btn" id="btnFlagra" ${st.ocupado ? "disabled" : ""} title="Use quando uma propaganda aparecer do nada">${ic("crosshair")}Pegar no flagra</button>
        </div>
        <button class="btn largo" id="btnFinalizar" ${st.ocupado ? "disabled" : ""}>${ic("file-text")}Finalizar e gerar relatório</button>
        <button class="btn pequeno" id="btnDesc">${ic("plug")}Desconectar</button>
        <div id="progresso">${progressoHtml()}</div>
      </section>
      ${st.tela === "finalizar" ? finalizarHtml() : ""}
      ${st.resultado ? resultadoHtml() : ""}
      ${st.ultimoCache ? cacheHtml() : ""}
      ${st.flagra ? flagraHtml() : ""}
      ${sistemaHtml()}
      ${st.apps.length ? listaHtml() : ""}
      ${arquivosHtml()}`) + `
      <section class="cartao" id="historico">${historicoHtml()}</section>`;
    aplicarLarguras($app);
    ligar();
  }
  function cacheHtml() {
    const c = st.ultimoCache;
    return `<section class="cartao">${cab("sparkle", "Cache limpo")}
      <div class="kpis c2"><div class="kpi"><b class="verde">${c.liberado > 1024 ? mb(c.liberado) : "0 MB"}</b><small>Espaço liberado</small></div>
        <div class="kpi"><b>${st.armaz ? gb(st.armaz.livreKb) : "—"}</b><small>Armazenamento livre</small></div></div>
      ${caixa("verde", "check", c.liberado > 1024 ? "Cache limpo com sucesso." : "Cache limpo — não havia muito acumulado.")}</section>`;
  }
  function ligar() {
    const on = (id, fn) => { const el = document.getElementById(id); if (el) el.onclick = fn; };
    on("btnConectar", conectar); on("btnDesc", desconectar); on("btnVarrer", varrer); on("btnCache", limparCache); on("btnFlagra", pegarNoFlagra);
    on("btnRemover", () => agir("remover")); on("btnDesativar", () => agir("desativar")); on("btnAdmins", abrirAdmins); on("btnBase", consultarBase);
    on("btnArquivos", procurarArquivos); on("btnApagarArq", apagarArquivos);
    on("btnCompleta", limpezaCompleta);
    on("btnFinalizar", () => { st.tela = "finalizar"; desenhar(); document.getElementById("cardFinalizar")?.scrollIntoView({ behavior: "smooth", block: "center" }); });
    on("btnCancelarFin", () => { st.tela = "inicio"; desenhar(); });
    on("btnConfirmarFin", finalizar);
    on("btnVerRelatorio", () => { st.tela = "relatorio"; st.relDaLista = false; desenhar(); window.scrollTo(0, 0); });
    $app.querySelectorAll("[data-rel]").forEach((b) => (b.onclick = () => abrirRelatorioSalvo(b.dataset.rel)));
    $app.querySelectorAll("[data-arq]").forEach((cx) => (cx.onchange = () => { cx.checked ? st.arquivos.marcados.add(cx.dataset.arq) : st.arquivos.marcados.delete(cx.dataset.arq); desenhar(); }));
    on("btnFecharRes", () => { st.resultado = null; desenhar(); });
    on("btnFecharFlagra", () => { st.flagra = null; desenhar(); });
    $app.querySelectorAll("[data-filtro]").forEach((b) => (b.onclick = () => { st.filtro = b.dataset.filtro; desenhar(); }));
    $app.querySelectorAll("[data-marcar]").forEach((cx) => (cx.onchange = () => { cx.checked ? st.marcados.add(cx.dataset.marcar) : st.marcados.delete(cx.dataset.marcar); atualizarBarra(); }));
    $app.querySelectorAll("[data-confio]").forEach((b) => (b.onclick = () => alternarConfio(b.dataset.confio)));
    $app.querySelectorAll("[data-reativar]").forEach((b) => (b.onclick = () => reativar(b.dataset.reativar)));
    $app.querySelectorAll("[data-detalhes]").forEach((b) => (b.onclick = () => { const p = b.dataset.detalhes; if (st.abertos.has(p)) st.abertos.delete(p); else { st.abertos.add(p); st.foco = "detalhes"; } desenhar(); }));
    $app.querySelectorAll("[data-abrir-info]").forEach((b) => (b.onclick = () => abrirInfoNoCelular(b.dataset.abrirInfo)));
    $app.querySelectorAll("[data-ir]").forEach((b) => (b.onclick = () => { st.filtro = "todos"; desenhar(); document.querySelector(`[data-app="${b.dataset.ir}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" }); }));
    const ib = document.getElementById("inpBusca");
    if (ib && !ib.dataset.ok) { ib.dataset.ok = "1"; ib.oninput = () => { st.busca = ib.value; atualizarListaApps(); }; }
    on("btnBuscarTodos", () => { st.filtro = "todos"; desenhar(); const i = document.getElementById("inpBusca"); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } });
    on("btnMarcarTodos", () => { visiveis().forEach((a) => st.marcados.add(a.pacote)); desenhar(); });
    on("btnDesmarcar", () => { st.marcados.clear(); desenhar(); });
  }
  function atualizarBarra() {
    const n = st.marcados.size, el = document.getElementById("barraAcao");
    if (!el) return;
    el.querySelector("b").textContent = `${n} ${n === 1 ? "selecionado" : "selecionados"}`;
    el.querySelectorAll("button.btn").forEach((b) => (b.disabled = !n || st.ocupado));
  }
  const semAcento = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  function porFiltro() {
    if (st.filtro === "suspeitos") return suspeitos();
    if (st.filtro === "desativados") return st.apps.filter((a) => a.desativado);
    return st.apps;
  }
  function visiveis() {
    const b = semAcento(st.busca).trim();
    const l = porFiltro();
    return b ? l.filter((a) => semAcento(a.nome).includes(b) || semAcento(a.pacote).includes(b)) : l;
  }
  function appsListaHtml() {
    const lista = visiveis();
    if (lista.length) return lista.map(appHtml).join("");
    if (st.busca && st.filtro !== "todos") return `<p class="nota">Nenhum app com “${esc(st.busca)}” nesta lista. <button class="link" id="btnBuscarTodos">Procurar em Todos</button></p>`;
    if (st.busca) return `<p class="nota">Nenhum app instalado com “${esc(st.busca)}”.</p>`;
    return `<p class="nota">${st.filtro === "suspeitos" ? "Nenhum app suspeito encontrado." : "Nada aqui."}</p>`;
  }
  function atualizarListaApps() {
    const el = document.getElementById("listaApps"); if (!el) return;
    el.innerHTML = appsListaHtml();
    ligar();
  }
  const NIVEL = { alto: ["Perigoso", "alto"], medio: ["Suspeito", "medio"], info: ["Fora da loja", "info"], ok: ["OK", "ok"], confiavel: ["Você confia", "ok"] };
  function listaHtml() {
    const s = suspeitos(), alto = s.filter((a) => a.nivel === "alto").length;
    const n = st.marcados.size;
    const B = st.baseConsultada;
    const remover = (pri) => `<button class="btn pequeno ${pri ? "perigo-cheio" : "perigo"}" id="btnRemover" ${!n || st.ocupado ? "disabled" : ""}>${ic("trash-2")}Remover</button>`;
    const desativar = (pri) => `<button class="btn pequeno ${pri ? "primario" : ""}" id="btnDesativar" ${!n || st.ocupado ? "disabled" : ""}>${ic("ban")}Desativar</button>`;
    return `<section class="cartao" id="cardApps">
      ${cab("scan-line", "Aplicativos analisados")}
      <div class="kpis">
        <div class="kpi"><b class="vermelho">${alto}</b><small>Perigosos</small></div>
        <div class="kpi"><b class="ambar">${s.length - alto}</b><small>Suspeitos</small></div>
        <div class="kpi"><b>${st.apps.length}</b><small>Instalados</small></div>
      </div>
      <div class="seg c${st.desativados.size ? 3 : 2} abas">
        <button data-filtro="suspeitos" class="${st.filtro === "suspeitos" ? "ativo" : ""}">Suspeitos (${s.length})</button>
        <button data-filtro="todos" class="${st.filtro === "todos" ? "ativo" : ""}">Todos (${st.apps.length})</button>
        ${st.desativados.size ? `<button data-filtro="desativados" class="${st.filtro === "desativados" ? "ativo" : ""}">Desativados (${st.apps.filter((a) => a.desativado).length})</button>` : ""}
      </div>
      <p class="nota">Apps de empresas conhecidas instalados pela loja ficam de fora, salvo sinais de clonagem. Revise os itens marcados antes de remover.</p>
      ${!B ? caixa("roxo", "triangle-alert", "Consultar a base mundial de vírus", "Compare com ameaças conhecidas na MalwareBazaar.")
        : B.achados ? caixa("vermelho", "triangle-alert", `${B.achados} ${B.achados === 1 ? "vírus conhecido encontrado" : "vírus conhecidos encontrados"}`, `${B.total} apps consultados · MalwareBazaar`)
        : caixa("verde", "circle-check", "Nenhum vírus conhecido", `${B.total} apps consultados · MalwareBazaar`)}
      <button class="btn largo" id="btnBase" ${st.ocupado ? "disabled" : ""}>${ic("scan-line")}${B ? "Consultar de novo" : "Consultar base de vírus"}</button>
      <div class="barra-sel" id="barraAcao"><b>${n} ${n === 1 ? "selecionado" : "selecionados"}</b>
        <div class="dir">${cfgAtual().acaoPadrao === "remover" ? desativar(false) + remover(true) : remover(false) + desativar(true)}</div></div>
      <div class="busca">${ic("search")}<input id="inpBusca" type="search" placeholder="Pesquisar app pelo nome ou pacote" value="${esc(st.busca || "")}" autocomplete="off" aria-label="Pesquisar app"></div>
      <div class="sel-rapida"><button class="link" id="btnMarcarTodos">Marcar todos</button><button class="link" id="btnDesmarcar">Desmarcar todos</button></div>
      <div class="apps" id="listaApps">${appsListaHtml()}</div>
    </section>`;
  }
  function appHtml(a) {
    const [rot, cls] = NIVEL[a.nivel] || NIVEL.ok;
    const aberto = st.abertos.has(a.pacote), confio = st.confiaveis.has(a.pacote);
    return `<div class="app ${cls}" data-app="${esc(a.pacote)}">
      <div class="app-cab">
        <label class="chk"><input type="checkbox" data-marcar="${esc(a.pacote)}" ${st.marcados.has(a.pacote) ? "checked" : ""} aria-label="Selecionar ${esc(a.nome)}"><i>${ic("check")}</i></label>
        <div class="app-id"><b>${esc(a.nome)}</b><small>${esc(a.pacote)}</small>${a.instalado ? `<small>Instalado em ${dataBR(a.instalado)}</small>` : ""}</div>
        <div class="pilulas"><span class="pilula ${cls}">${rot}</span>${a.desativado ? `<span class="pilula info">Desativado</span>` : ""}</div>
      </div>
      ${a.motivos.length ? `<ul class="motivos">${a.motivos.map((m) => `<li class="${/^Vírus conhecido/.test(m.t) ? "virus" : ""}">${esc(m.t)}</li>`).join("")}</ul>` : ""}
      <div class="app-acoes">
        <button class="mini ${confio ? "ativo" : ""}" data-confio="${esc(a.pacote)}" title="Marcar como confiável">${ic("check")}${confio ? "Confiável" : "Confio"}</button>
        <button class="mini ${aberto ? "ativo" : ""}" data-detalhes="${esc(a.pacote)}">${ic("eye")}Detalhes</button>
        ${a.desativado ? `<button class="mini" data-reativar="${esc(a.pacote)}">${ic("rotate-ccw")}Reativar</button>` : ""}
      </div>
      ${aberto ? detalhesHtml(a) : ""}
    </div>`;
  }
  const NOMES_PERM = {
    RECEIVE_BOOT_COMPLETED: "Ligar sozinho quando o celular inicia", SYSTEM_ALERT_WINDOW: "Aparecer por cima de outros apps", REQUEST_INSTALL_PACKAGES: "Instalar outros apps",
    QUERY_ALL_PACKAGES: "Ver todos os apps instalados", READ_SMS: "Ler SMS", RECEIVE_SMS: "Receber SMS", SEND_SMS: "Enviar SMS", READ_CONTACTS: "Ler contatos",
    CAMERA: "Câmera", RECORD_AUDIO: "Microfone", ACCESS_FINE_LOCATION: "Localização exata", ACCESS_BACKGROUND_LOCATION: "Localização em segundo plano",
    READ_CALL_LOG: "Ler histórico de ligações", CALL_PHONE: "Fazer ligações", POST_NOTIFICATIONS: "Mostrar notificações", INTERNET: "Internet",
    READ_EXTERNAL_STORAGE: "Ler arquivos", WRITE_EXTERNAL_STORAGE: "Gravar arquivos", READ_MEDIA_IMAGES: "Ver fotos", READ_PHONE_STATE: "Ver dados do telefone",
    FOREGROUND_SERVICE: "Rodar em segundo plano", WAKE_LOCK: "Manter o celular acordado", USE_FULL_SCREEN_INTENT: "Abrir em tela cheia",
    BIND_ACCESSIBILITY_SERVICE: "Acessibilidade", BIND_DEVICE_ADMIN: "Administrador do dispositivo", PACKAGE_USAGE_STATS: "Ver uso dos apps",
  };
  function detalhesHtml(a) {
    const perms = (a.perms || []).map((x) => x.replace(/^.*permission\./, "")).sort();
    const importantes = perms.filter((x) => NOMES_PERM[x]), outras = perms.filter((x) => !NOMES_PERM[x]);
    const hashCurto = a.hash ? a.hash.slice(0, 8) + "…" + a.hash.slice(-4) : "";
    return `<div class="det">
      <b class="det-tit">Informações técnicas</b>
      <dl>
        <dt>Pacote</dt><dd>${esc(a.pacote)}</dd>
        ${a.versao ? `<dt>Versão</dt><dd>${esc(a.versao)}</dd>` : ""}
        <dt>Origem</dt><dd>${esc(a.loja || "Fora da loja")}${a.instalador ? ` · ${esc(a.instalador)}` : ""}</dd>
        ${a.instalado ? `<dt>Instalado em</dt><dd>${dataBR(a.instalado)}${a.deFabrica ? " · data padrão de app de fábrica" : ""}</dd>` : ""}
        ${a.atualizado ? `<dt>Atualizado em</dt><dd>${dataBR(a.atualizado)}</dd>` : ""}
        ${a.apk ? `<dt>Arquivo</dt><dd>${esc(a.apk.replace(/^\/data\/app\/.*\//, "/data/app/…/"))}</dd>` : ""}
        ${a.hash ? `<dt>SHA-256</dt><dd title="${esc(a.hash)}">${esc(hashCurto)} · ${a.virus ? `<b class="vermelho">vírus ${esc(a.virus.assinatura || "conhecido")}</b>` : "não consta na base de vírus"}</dd>` : ""}
      </dl>
      ${importantes.length ? `<p class="det-perm">Pode: ${importantes.map((x) => esc(NOMES_PERM[x].toLowerCase())).join(", ")}.</p>` : ""}
      ${outras.length ? `<details class="det-mais"><summary>Outras ${outras.length} permissões</summary><p>${outras.map(esc).join(", ")}</p></details>` : ""}
      <div class="det-acoes">
        <button class="mini" data-abrir-info="${esc(a.pacote)}">${ic("smartphone")}Abrir no celular</button>
        <a class="mini" href="https://play.google.com/store/apps/details?id=${encodeURIComponent(a.pacote)}" target="_blank" rel="noopener noreferrer">${ic("search")}Ver na Play Store</a>
        <a class="mini" href="https://www.google.com/search?q=${encodeURIComponent('"' + a.pacote + '"')}" target="_blank" rel="noopener noreferrer">${ic("search")}Pesquisar no Google</a>
      </div></div>`;
  }
  // ---------------- base de vírus (MalwareBazaar) ----------------
  async function consultarBase() {
    if (!st.cel || st.ocupado || !st.apps.length) return;
    const alvos = st.apps.filter((a) => !a.empresa && a.nivel !== "confiavel" && a.apk && /^\/[\w\/.~=+-]+\.apk$/.test(a.apk));
    if (!alvos.length) return aviso("Nenhum app para consultar (só apps de empresas conhecidas)");
    st.ocupado = true;
    const hashDe = {};
    try {
      const LOTE = 6;
      for (let i = 0; i < alvos.length; i += LOTE) {
        const parte = alvos.slice(i, i + LOTE);
        st.progresso = { t: `Calculando a impressão digital dos apps… ${Math.min(i + LOTE, alvos.length)} de ${alvos.length}`, p: Math.round((80 * i) / alvos.length) }; desenharProgresso();
        const out = await sh(parte.map((a) => `sha256sum "${a.apk}" 2>/dev/null`).join("; "));
        for (const l of out.split(/\r?\n/)) {
          const m = l.trim().match(/^([a-f0-9]{64})\s+(\S+)$/);
          if (m) { const a = parte.find((x) => x.apk === m[2]); if (a) hashDe[a.pacote] = m[1]; }
        }
      }
      const hashes = Object.values(hashDe);
      if (!hashes.length) throw new Error("não consegui ler os arquivos dos apps");
      st.progresso = { t: `Consultando ${hashes.length} apps na base de vírus MalwareBazaar…`, p: 85 }; desenharProgresso();
      const achados = {};
      for (let i = 0; i < hashes.length; i += 100) {
        const { data, error } = await sb.functions.invoke("limpeza-malware", { body: { hashes: hashes.slice(i, i + 100) } });
        if (error) {
          let det = ""; try { det = (await error.context.json()).erro; } catch (e) { /* sem detalhe */ }
          throw new Error(det === "sem_chave" ? "a chave da MalwareBazaar ainda não foi cadastrada no Supabase"
            : det === "chave_invalida" ? "a chave da MalwareBazaar está errada" : (error.message || "falha na consulta"));
        }
        Object.assign(achados, data.achados || {});
      }
      let n = 0;
      st.apps = st.apps.map((a) => {
        const h = hashDe[a.pacote]; if (!h) return a;
        const x = achados[h];
        if (!x) return { ...a, hash: h, baseOk: true };
        n++;
        const nome = x.assinatura || (x.tags || []).join(", ") || "malware";
        return { ...a, hash: h, virus: x, nivel: "alto", preMarcar: true,
          motivos: [{ t: `Vírus conhecido na base MalwareBazaar: ${nome}`, nivel: "alto" }, ...a.motivos] };
      });
      st.apps.forEach((a) => { if (a.virus) st.marcados.add(a.pacote); });
      st.apps.sort((a, b) => ordemNivel(a.nivel) - ordemNivel(b.nivel) || a.nome.localeCompare(b.nome, "pt-BR"));
      st.baseConsultada = { total: hashes.length, achados: n, em: new Date() }; st.foco = "base";
      await registrarAcao({ acao: "base", consultados: hashes.length, virus: n });
      aviso(n ? `Atenção: ${n} ${n === 1 ? "app é vírus conhecido" : "apps são vírus conhecidos"}!` : `Nenhum dos ${hashes.length} apps está na base de vírus`, !!n);
    } catch (e) { aviso("Não consegui consultar a base: " + (e.message || e), true); }
    st.ocupado = false; st.progresso = null; desenhar();
  }

  async function abrirInfoNoCelular(p) {
    if (!PACOTE_OK.test(p)) return;
    await sh(`am start -a android.settings.APPLICATION_DETAILS_SETTINGS -d package:${p}`);
    aviso("Abri a tela de informações do app no celular");
  }

  function resultadoHtml() {
    const r = st.resultado, verbo = r.tipo === "remover" ? "removidos" : "desativados";
    return `<section class="cartao">
      ${cab("check", `${r.ok.length} ${r.ok.length === 1 ? "app" : "apps"} ${r.ok.length === 1 ? verbo.slice(0, -1) : verbo}`, `<button class="btn-icone fechar" id="btnFecharRes" aria-label="Fechar">${ic("x")}</button>`)}
      ${r.admin.length ? caixa("ambar", "triangle-alert", `${r.admin.length} ${r.admin.length === 1 ? "app administrador" : "apps administradores"}: ${r.admin.map((a) => esc(a.nome)).join(", ")}`,
        "O Android não permite removê-lo diretamente. Desmarque-o na tela de administradores e tente novamente. Se não der, a saída mais segura é a restauração de fábrica.",
        `<button class="btn pequeno" id="btnAdmins">${ic("settings")}Abrir tela de administradores</button>`) : ""}
      ${r.falha.length ? caixa("vermelho", "info", `Não deu certo com ${r.falha.length}`, r.falha.map((f) => `${esc(f.a.nome)}: ${esc(f.out || "sem resposta")}`).join("<br>") + "<br>Alguns apps de fábrica não podem ser removidos. Tente Desativar.") : ""}
      <p class="nota">Reinicie o celular e execute uma nova varredura.</p></section>`;
  }
  function flagraHtml() {
    const f = st.flagra;
    const linhas = f.pacs.map((p) => {
      const a = st.apps.find((x) => x.pacote === p);
      if (!a) return `<div class="linha">${ic("info", "suave")}<div><b>${esc(p)}</b><small>${st.apps.length ? "App do sistema, de fábrica ou já removido" : "Faça a varredura para ver detalhes"}</small></div></div>`;
      const [rot, cls] = NIVEL[a.nivel] || NIVEL.ok, ruim = cls === "alto" || cls === "medio";
      return `<div class="linha">${ic(ruim ? "triangle-alert" : "check", ruim ? "vermelho" : "verde")}<div><b>${esc(a.nome)}</b><small>${esc(p)} · ${rot} · <button class="link" data-ir="${esc(p)}">Ver na lista</button></small></div></div>`;
    }).join("");
    return `<section class="cartao" id="cardFlagra">
      ${cab("crosshair", "Quem estava na tela agora", `<button class="btn-icone fechar" id="btnFecharFlagra" aria-label="Fechar">${ic("x")}</button>`)}
      ${f.pacs.length ? `<p class="nota">O primeiro da lista estava aberto no momento. Os demais foram usados recentemente.</p><div class="linhas">${linhas}</div>`
        : `<p class="nota">Não havia nenhum app na frente (só a tela inicial). Toque em “Pegar no flagra” enquanto a propaganda estiver aparecendo.</p>`}
    </section>`;
  }
  function historicoHtml() {
    const topo = cab("history", "Histórico de análises");
    if (!st.historico.length) return `${topo}<p class="nota">Ainda não há varreduras registradas.</p>`;
    return `${topo}<div class="linhas">${st.historico.map((h) => {
      const r = h.resumo || {}, ac = r.acoes || [];
      const rem = ac.filter((x) => x.acao === "remover").length, des = ac.filter((x) => x.acao === "desativar").length, cache = ac.some((x) => x.acao === "cache");
      const base = ac.filter((x) => x.acao === "base").pop();
      const pend = (r.alto || 0) + (r.medio || 0);
      const partes = rem || des
        ? [rem ? `${rem} ${rem === 1 ? "removido" : "removidos"}` : "", des ? `${des} ${des === 1 ? "desativado" : "desativados"}` : "", `${pend} ${pend === 1 ? "pendente" : "pendentes"}`]
        : [`${r.alto || 0} ${r.alto === 1 ? "perigoso" : "perigosos"}`, `${r.medio || 0} ${r.medio === 1 ? "suspeito" : "suspeitos"}`];
      if (cache) partes.push("cache limpo");
      if (base && base.virus) partes.push(`${base.virus} com vírus`);
      const d = new Date(h.criado_em);
      return `<div class="linha">${ic("smartphone", "suave")}<div><b>${esc((h.aparelho || "Celular").replace(/^./, (c) => c.toUpperCase()))}</b>
        <small>${d.toLocaleDateString("pt-BR")} · ${d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })} · Android ${esc(h.android || "")}</small>
        <small>${partes.filter(Boolean).join(" · ")}</small></div>${r.relatorio ? `<button class="mini" data-rel="${esc(h.id)}">${ic("file-text")}Relatório</button>` : ""}</div>`;
    }).join("")}</div>`;
  }
  function desenharHistorico() { const el = document.getElementById("historico"); if (el) el.innerHTML = historicoHtml(); }

  montarMoldura();
  iniciar();
})();
