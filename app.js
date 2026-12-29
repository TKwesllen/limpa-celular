/* Limpa Celular — varre, mostra os suspeitos e limpa um Android ligado por cabo USB (ADB pelo navegador) */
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
    el.textContent = msg; el.className = "aviso" + (ruim ? " ruim" : ""); el.hidden = false;
    clearTimeout(avisoT); avisoT = setTimeout(() => (el.hidden = true), ruim ? 6000 : 2600);
  }
  function checar({ error }, oque) { if (error) { console.error(error); aviso(`Erro ao ${oque}: ${error.message}`, true); throw error; } }
  document.getElementById("logo").innerHTML = ic("shield-check");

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
  async function salvarConfig(muda) {
    st.cfg = { ...cfgAtual(), ...muda };
    aplicarTema();
    try { localStorage.setItem("limpa_tema", st.cfg.tema); } catch (e) { /* sem armazenamento */ }
    try { checar(await sb.from("limpeza_config").upsert({ user_id: st.user.id, config: st.cfg, atualizado_em: new Date().toISOString() }, { onConflict: "user_id" }), "salvar as configurações"); aviso("Configuração salva"); }
    catch (e) { /* aviso já mostrado */ }
    // reavalia a lista com as regras novas
    if (st.ctx && st.apps.length) reavaliar();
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
    document.getElementById("btnSair").hidden = false;
    document.getElementById("btnSair").innerHTML = ic("log-out");
    const bc = document.getElementById("btnConfig"); bc.hidden = false; bc.innerHTML = ic("settings");
    bc.onclick = () => { st.tela = st.tela === "config" ? "inicio" : "config"; desenhar(); window.scrollTo(0, 0); };
    await Promise.all([carregarConfiaveis(), carregarConfig().catch(() => { st.cfg = { ...CFG_PADRAO }; })]);
    await limparHistoricoAntigo();
    await carregarHistorico();
    desenhar();
  }
  document.getElementById("btnSair").onclick = async () => {
    if (st.cel) await desconectar();
    await sb.auth.signOut(); location.reload();
  };
  function telaLogin() {
    $app.innerHTML = `<section class="cartao login">
      <span class="selo-grande">${ic("shield-check")}</span>
      <h1>Limpa Celular</h1><p class="suave">Entre com a mesma conta dos seus outros apps.</p>
      <form id="formLogin">
        <label class="campo">${ic("mail")}<input name="email" type="email" autocomplete="username" placeholder="E-mail" required></label>
        <label class="campo">${ic("lock")}<input name="senha" type="password" autocomplete="current-password" placeholder="Senha" required></label>
        <button class="btn primario largo" type="submit">Entrar</button>
      </form></section>`;
    document.getElementById("formLogin").onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target, btn = f.querySelector("button"); btn.disabled = true;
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
    const r = await sb.from("limpeza_varreduras").select("id,aparelho,android,resumo,criado_em").order("criado_em", { ascending: false }).limit(15);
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
      st.filtro = "suspeitos"; st.baseConsultada = null;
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
    const add = (ok, t, d) => itens.push({ ok, t, d });
    if (su.length || magisk.length) add(false, "Celular com root (acesso total ao sistema)", `Encontrado: ${[...su, ...magisk].join(", ")}. Se não foi você que fez, é sinal grave: um vírus pode ter se instalado no sistema. A saída mais segura é restaurar de fábrica.`);
    else add(true, "Sem root", "Não há sinais de acesso total ao sistema.");
    const modificado = /test-keys/.test(tags || "") || /userdebug|eng/.test(tipo || "") || debug === "1";
    if (modificado) add(false, "Sistema não oficial ou modificado", `Assinatura do sistema: ${tags || "?"}, tipo: ${tipo || "?"}. Em aparelho genérico ou de procedência duvidosa, o sistema pode já vir com vírus de fábrica.`);
    else add(true, "Sistema oficial do fabricante", "O sistema está assinado pelo fabricante.");
    if (boot === "orange" || travado === "0") add(false, "Bootloader desbloqueado", "Permite trocar o sistema. Se você não desbloqueou, procure a assistência ou restaure o sistema oficial.");
    else if (boot === "red" || boot === "yellow") add(false, "Verificação do sistema com alerta", `Estado da verificação de inicialização: ${boot}.`);
    else if (boot === "green") add(true, "Inicialização verificada", "O celular confere o sistema toda vez que liga.");
    if (patch && /^\d{4}-\d{2}/.test(patch)) {
      const meses = Math.floor((Date.now() - Date.parse(patch.slice(0, 7) + "-01")) / (30.4 * 864e5));
      if (meses > 12) add(false, `Atualização de segurança antiga (${patch.slice(0, 7).split("-").reverse().join("/")})`, `Faz ${meses} meses sem correções de segurança: arquivos "armadilha" (PDF, imagem, vídeo) podem explorar falhas antigas. Veja em Configurações → Atualização de software.`);
      else add(true, `Atualização de segurança em dia (${patch.slice(0, 7).split("-").reverse().join("/")})`, "");
    }
    st.sistema = itens;
  }
  function sistemaHtml() {
    if (!st.sistema) return "";
    const ruins = st.sistema.filter((x) => !x.ok);
    return `<section class="cartao sistema ${ruins.length ? "ruim" : ""}">
      <div class="cab">${ic(ruins.length ? "shield-alert" : "shield-check")}<h2>Sistema do celular: ${ruins.length ? `${ruins.length} ${ruins.length === 1 ? "alerta" : "alertas"}` : "tudo certo"}</h2></div>
      <ul class="sis">${st.sistema.map((x) => `<li class="${x.ok ? "ok" : "ruim"}">${ic(x.ok ? "circle-check" : "triangle-alert")}<div><b>${esc(x.t)}</b>${x.d ? `<small>${esc(x.d)}</small>` : ""}</div></li>`).join("")}</ul>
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
      st.arquivos = { lista, consultou, marcados: new Set(lista.map((a) => a.caminho)) };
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
  function arquivosHtml() {
    const A = st.arquivos;
    const topo = `<div class="cab">${ic("hard-drive")}<h2>Arquivos de instalação (APK) guardados</h2></div>`;
    if (!A) return `<section class="cartao">${topo}<p class="nota">Golpes costumam chegar como arquivo APK pelo WhatsApp, Telegram ou download (“atualize o app”, “comprovante.apk”). Mesmo sem instalar, o arquivo fica guardado esperando alguém tocar. Procure e apague os que você não reconhece.</p>
      <button class="btn" id="btnArquivos" ${st.ocupado ? "disabled" : ""}>${ic("search")}Procurar arquivos APK</button></section>`;
    const nv = A.lista.filter((a) => a.virus).length, n = A.marcados.size;
    return `<section class="cartao">${topo}
      ${A.lista.length ? `<p class="nota">${A.lista.length} ${A.lista.length === 1 ? "arquivo encontrado" : "arquivos encontrados"}${A.consultou ? (nv ? ` · <b class="txt-ruim">${nv} com vírus conhecido</b>` : " · nenhum está na base de vírus") : " · não consegui consultar a base de vírus agora"}. Todos já vêm marcados: arquivo APK guardado raramente é útil depois de instalar.</p>
      <div class="apps">${A.lista.map((a) => `<div class="app ${a.virus ? "alto" : "info"}">
        <label class="marca-app"><input type="checkbox" data-arq="${esc(a.caminho)}" ${A.marcados.has(a.caminho) ? "checked" : ""} aria-label="Selecionar ${esc(a.nome)}"><i></i></label>
        <div class="app-txt"><div class="app-nome"><b>${esc(a.nome)}</b>${a.virus ? `<span class="nivel alto">Vírus: ${esc(a.virus.assinatura || "conhecido")}</span>` : ""}</div>
          <small class="pacote">${esc(a.pasta)} · ${tam(a.tamanho)} · ${a.data.toLocaleDateString("pt-BR")}</small>
          <small class="pacote">${esc(a.caminho)}</small></div></div>`).join("")}</div>
      <div class="barra-acao"><b>${n} ${n === 1 ? "selecionado" : "selecionados"}</b>
        <button class="btn" id="btnArquivos" ${st.ocupado ? "disabled" : ""}>${ic("rotate-ccw")}Procurar de novo</button>
        <button class="btn perigo" id="btnApagarArq" ${!n || st.ocupado ? "disabled" : ""}>${ic("trash-2")}Apagar</button></div>`
      : `<p class="vazio">Nenhum arquivo APK guardado no celular 🎉</p><button class="btn" id="btnArquivos" ${st.ocupado ? "disabled" : ""}>${ic("rotate-ccw")}Procurar de novo</button>`}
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
      st.flagra = { em: new Date(), pacs };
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
      em: new Date(), aparelho: `${st.info.fabricante} ${st.info.modelo}`.trim(), android: st.info.android,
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
    return `<section class="cartao destaque" id="cardFinalizar">
      <div class="cab">${ic("circle-check")}<h2>Finalizar a limpeza</h2></div>
      <label class="opcao"><input type="checkbox" id="finDepuracao" checked><span><b>Desligar a Depuração USB</b><small>Por segurança: ninguém mais consegue mexer no celular pelo cabo. Para usar o site de novo, é só religar.</small></span></label>
      <label class="opcao"><input type="checkbox" id="finReiniciar" checked><span><b>Reiniciar o celular</b><small>Termina de fechar o que foi desativado ou removido.</small></span></label>
      <div class="linha-botoes"><button class="btn" id="btnCancelarFin">Voltar</button><button class="btn primario" id="btnConfirmarFin">${ic("circle-check")}Finalizar e ver relatório</button></div>
    </section>`;
  }
  function relatorioHtml() {
    const r = st.finalizado; if (!r) return "";
    const lib = r.livreAntes && r.livreDepois ? r.livreDepois - r.livreAntes : 0;
    const li = (arr, f) => arr.length ? `<ul>${arr.map(f).join("")}</ul>` : `<p class="suave">Nenhum.</p>`;
    return `<section class="cartao relatorio" id="relatorio">
      <div class="rel-topo"><div><h1>Relatório de limpeza</h1><p class="suave">${esc(r.aparelho)} · Android ${esc(r.android)} · ${r.em.toLocaleString("pt-BR", { dateStyle: "long", timeStyle: "short" })}</p></div>
        <span class="logo grande">${ic("shield-check")}</span></div>
      <div class="resumo">
        <div class="kpi"><b>${r.removidos.length + r.desativados.length}</b><small>apps removidos/desativados</small></div>
        <div class="kpi ${r.virusApps.length ? "alto" : ""}"><b>${r.virusApps.length}</b><small>vírus conhecidos</small></div>
        <div class="kpi"><b>${lib > 1024 ? mb(lib) : "—"}</b><small>espaço liberado</small></div>
      </div>
      <h2>Antes e depois</h2>
      <table class="rel-tab"><tr><th></th><th>Antes</th><th>Depois</th></tr>
        <tr><td>Espaço livre</td><td>${r.livreAntes ? gb(r.livreAntes) : "—"}</td><td>${r.livreDepois ? gb(r.livreDepois) : "—"}</td></tr>
        <tr><td>Apps instalados</td><td>${r.totalApps ?? "—"}</td><td>${r.totalApps !== null && r.totalApps !== undefined ? r.totalApps - r.removidos.length : "—"}</td></tr>
        <tr><td>Apps perigosos/suspeitos</td><td>${r.suspeitos ?? "—"}</td><td>${r.restantes.length}</td></tr></table>
      <h2>Apps removidos</h2>${li(r.removidos, (x) => `<li><b>${esc(x.nome || x.p)}</b> <small>${esc(x.p)}</small>${x.virus ? ` <span class="txt-ruim">— vírus ${esc(x.virus)}</span>` : ""}</li>`)}
      <h2>Apps desativados</h2>${li(r.desativados, (x) => `<li><b>${esc(x.nome || x.p)}</b> <small>${esc(x.p)}</small></li>`)}
      <h2>Base de vírus (MalwareBazaar)</h2>${r.baseConsultada ? (r.virusApps.length ? li(r.virusApps, (x) => `<li><b>${esc(x.nome)}</b> <small>${esc(x.p)}</small> <span class="txt-ruim">${esc(x.v || "")}</span> — ${esc(x.feito)}</li>`) : `<p>Consultada: nenhum vírus conhecido entre os apps.</p>`) : `<p class="suave">Não consultada.</p>`}
      <h2>Arquivos de instalação (APK) apagados</h2>${li(r.arquivosApagados, (x) => `<li>${esc(x)}</li>`)}
      <h2>Cache</h2><p>${r.limpouCache ? `Limpo${r.cacheKb > 1024 ? `: ${mb(r.cacheKb)} liberados` : ""}.` : "Não foi limpo."}</p>
      ${r.sistema.length ? `<h2>Alertas do sistema</h2><ul>${r.sistema.map((t) => `<li class="txt-ruim">${esc(t)}</li>`).join("")}</ul>` : ""}
      ${r.restantes.length ? `<h2>Apps marcados que continuam no celular</h2>${li(r.restantes, (x) => `<li>${esc(x.nome)} <small>${esc(x.p)}</small></li>`)}` : ""}
      <p class="nota">Dicas: instale apps só pela loja oficial, não abra arquivos .apk recebidos por mensagem e mantenha o celular atualizado.</p>
      <div class="linha-botoes nao-imprimir"><button class="btn" id="btnVoltarRel">${ic("rotate-ccw")}Voltar</button><button class="btn primario" id="btnImprimir">${ic("hard-drive")}Imprimir / salvar PDF</button></div>
    </section>`;
  }

  // ---------------- configurações ----------------
  function configHtml() {
    const c = cfgAtual();
    const cats = [["limpeza", "Limpeza, acelerador e bateria"], ["antivirus", "Antivírus"], ["lanterna", "Lanterna"], ["qr", "Leitor de QR Code"], ["pdf", "Leitor de PDF"], ["propaganda", "Tipos comuns de propaganda (papel de parede, VPN, temas…)"]];
    const seg = (nome, ops, atual) => `<div class="seg-op">${ops.map(([v, t]) => `<button data-cfg="${nome}" data-v="${v}" class="${String(atual) === String(v) ? "ativo" : ""}">${t}</button>`).join("")}</div>`;
    const chave = (nome, t, d, on) => `<label class="opcao"><input type="checkbox" data-chk="${nome}" ${on ? "checked" : ""}><span><b>${t}</b>${d ? `<small>${d}</small>` : ""}</span></label>`;
    const conf = [...st.confiaveis].sort();
    return `
      <div class="cfg-cab"><button class="btn-icone" id="btnFecharCfg" aria-label="Voltar">${ic("rotate-ccw")}</button><h1>Configurações</h1></div>
      <section class="cartao"><div class="cab">${ic("search")}<h2>Rigor da varredura</h2></div>
        ${seg("rigor", [["rigoroso", "Rigoroso"], ["equilibrado", "Equilibrado"], ["perigosos", "Só perigosos"]], c.rigor)}
        <p class="nota">${c.rigor === "rigoroso" ? "Marca também apps da loja que abrem por cima das telas, ligam sozinhos ou usam acessibilidade, e qualquer app de fora da loja. Aparecem mais itens para você revisar." : c.rigor === "perigosos" ? "Mostra só o que tem sinal forte: clones, vírus conhecidos, administrador/acessibilidade de fora da loja, padrão de propaganda escondida." : "Como está hoje: os tipos clássicos de propaganda (limpeza, antivírus, lanterna, QR, PDF) e os sinais fortes."}</p></section>
      <section class="cartao"><div class="cab">${ic("triangle-alert")}<h2>Categorias marcadas como suspeitas</h2></div>
        ${cats.map(([k, t]) => chave("cat:" + k, t, "", c.categorias[k] !== false)).join("")}</section>
      <section class="cartao"><div class="cab">${ic("thumbs-up")}<h2>Meus apps confiáveis</h2></div>
        ${conf.length ? `<div class="lista-simples">${conf.map((p) => `<div><span>${esc(p)}</span><button class="mini" data-tirar-confio="${esc(p)}">${ic("x")}Tirar</button></div>`).join("")}</div>` : `<p class="suave">Nenhum ainda. Toque em “Confio” num app da lista para ele nunca mais aparecer como suspeito.</p>`}</section>
      <section class="cartao"><div class="cab">${ic("shield-check")}<h2>Empresas confiáveis extras</h2></div>
        <p class="nota">Nome do pacote ou começo dele (ex: <b>com.meubanco</b> vale para com.meubanco.app, com.meubanco.cartao…). Nunca entram como suspeitos.</p>
        <form id="formExtra" class="linha-campo"><input id="inpExtra" placeholder="ex: br.com.minhaempresa" maxlength="120" autocomplete="off"><button class="btn" type="submit">${ic("check")}Adicionar</button></form>
        ${c.extras.length ? `<div class="lista-simples">${c.extras.map((p, i) => `<div><span>${esc(p)}</span><button class="mini" data-tirar-extra="${i}">${ic("x")}Tirar</button></div>`).join("")}</div>` : ""}</section>
      <section class="cartao"><div class="cab">${ic("sparkles")}<h2>Automação</h2></div>
        ${chave("autoBase", "Depois de varrer, já consultar a base de vírus", "", c.autoBase)}
        ${chave("autoArquivos", "Depois de varrer, já procurar arquivos APK guardados", "", c.autoArquivos)}
        <p class="campo-tit">Ação em destaque na lista</p>
        ${seg("acaoPadrao", [["desativar", "Desativar (dá para desfazer)"], ["remover", "Remover"]], c.acaoPadrao)}
        <p class="nota">O botão “Limpeza completa” sempre faz tudo (varrer, base de vírus, arquivos APK e cache) e deixa você escolher o que remover no fim.</p></section>
      <section class="cartao"><div class="cab">${ic("history")}<h2>Histórico</h2></div>
        <p class="campo-tit">Guardar as varreduras por</p>
        ${seg("historicoDias", [[0, "Sempre"], [30, "30 dias"], [90, "90 dias"], [180, "6 meses"]], c.historicoDias)}
        <button class="btn perigo" id="btnApagarHist">${ic("trash-2")}Apagar todo o histórico</button></section>
      <section class="cartao"><div class="cab">${ic("sparkles")}<h2>Tema</h2></div>
        ${seg("tema", [["escuro", "Escuro"], ["claro", "Claro"]], c.tema)}</section>`;
  }
  function ligarConfig() {
    const on = (id, fn) => { const el = document.getElementById(id); if (el) el.onclick = fn; };
    on("btnFecharCfg", () => { st.tela = "inicio"; desenhar(); });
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

  function desenhar() {
    if (!st.user) return;
    if (st.tela === "config") { $app.innerHTML = configHtml(); ligarConfig(); return; }
    if (st.tela === "relatorio" && st.finalizado) {
      $app.innerHTML = relatorioHtml();
      document.getElementById("btnImprimir").onclick = () => window.print();
      document.getElementById("btnVoltarRel").onclick = () => { st.tela = "inicio"; desenhar(); };
      return;
    }
    const semUsb = !(window.LimpaADB && window.LimpaADB.suportado);
    $app.innerHTML = `
      ${!st.cel ? `
      <section class="cartao destaque">
        <div class="cab">${ic("usb")}<h2>Conectar o celular</h2></div>
        ${semUsb ? `<p class="alerta">${ic("triangle-alert")}Este navegador não consegue usar o cabo USB. Abra este site no <b>Chrome</b> ou no <b>Edge</b> (no PC ou no Android).</p>` : ""}
        <ol class="passos">
          <li>No celular que vai ser limpo: <b>Configurações → Sobre o telefone → Informações do software</b> e toque <b>7 vezes</b> em <b>Número da versão</b> (ativa as Opções do desenvolvedor).</li>
          <li>Em <b>Configurações → Opções do desenvolvedor</b>, ligue a <b>Depuração USB</b>.</li>
          <li>Ligue o cabo: no PC, cabo USB comum; em outro celular, cabo ou adaptador <b>OTG</b>. Deixe a tela do celular desbloqueada.</li>
          <li>Toque em <b>Conectar</b>, escolha o aparelho e, no celular, toque em <b>Permitir</b>.</li>
        </ol>
        <button class="btn primario largo grande" id="btnConectar" ${semUsb || st.ocupado ? "disabled" : ""}>${ic("plug")}Conectar celular</button>
        <p class="nota">No PC com Windows, se não aparecer o celular: feche programas que usam o celular (ex.: ADB, Android Studio, Samsung Smart Switch). Um celular não consegue varrer a si mesmo — use o PC ou um segundo celular.</p>
        <div id="progresso">${progressoHtml()}</div>
        ${st.finalizado ? `<button class="btn largo" id="btnVerRelatorio">${ic("history")}Ver o relatório da última limpeza</button>` : ""}
      </section>` : `
      <section class="cartao aparelho">
        <div class="ap-topo"><span class="selo-grande">${ic("smartphone")}</span>
          <div><b>${esc(st.info.fabricante)} ${esc(st.info.modelo)}</b><small>Android ${esc(st.info.android)}${st.armaz ? ` · ${gb(st.armaz.livreKb)} livres de ${gb(st.armaz.totalKb)}` : ""}</small></div>
          <button class="btn-icone" id="btnDesc" aria-label="Desconectar" title="Desconectar">${ic("unplug")}</button></div>
        ${st.armaz ? `<div class="barra armaz"><i data-w="${Math.round(100 * st.armaz.usadoKb / st.armaz.totalKb)}"></i></div>` : ""}
        <div class="acoes-grade">
          <button class="btn primario span" id="btnCompleta" ${st.ocupado ? "disabled" : ""}>${ic("sparkles")}Limpeza completa</button>
          <button class="btn" id="btnVarrer" ${st.ocupado ? "disabled" : ""}>${ic("search")}${st.apps.length ? "Varrer de novo" : "Só varrer"}</button>
          <button class="btn" id="btnCache" ${st.ocupado ? "disabled" : ""}>${ic("sparkles")}Limpar cache</button>
          <button class="btn" id="btnFlagra" ${st.ocupado ? "disabled" : ""} title="Use quando uma propaganda aparecer do nada">${ic("crosshair")}Pegar no flagra</button>
          <button class="btn span" id="btnFinalizar" ${st.ocupado ? "disabled" : ""}>${ic("circle-check")}Finalizar e gerar relatório</button>
        </div>
        <div id="progresso">${progressoHtml()}</div>
      </section>
      ${st.tela === "finalizar" ? finalizarHtml() : ""}
      ${sistemaHtml()}
      ${st.flagra ? flagraHtml() : ""}
      ${st.resultado ? resultadoHtml() : ""}
      ${st.apps.length ? listaHtml() : ""}
      ${arquivosHtml()}`}
      <section class="cartao" id="historico">${historicoHtml()}</section>`;
    aplicarLarguras($app);
    ligar();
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
    on("btnVerRelatorio", () => { st.tela = "relatorio"; desenhar(); });
    $app.querySelectorAll("[data-arq]").forEach((cx) => (cx.onchange = () => { cx.checked ? st.arquivos.marcados.add(cx.dataset.arq) : st.arquivos.marcados.delete(cx.dataset.arq); desenhar(); }));
    on("btnFecharRes", () => { st.resultado = null; desenhar(); });
    on("btnFecharFlagra", () => { st.flagra = null; desenhar(); });
    $app.querySelectorAll("[data-filtro]").forEach((b) => (b.onclick = () => { st.filtro = b.dataset.filtro; desenhar(); }));
    $app.querySelectorAll("[data-marcar]").forEach((cx) => (cx.onchange = () => { cx.checked ? st.marcados.add(cx.dataset.marcar) : st.marcados.delete(cx.dataset.marcar); atualizarBarra(); }));
    $app.querySelectorAll("[data-confio]").forEach((b) => (b.onclick = () => alternarConfio(b.dataset.confio)));
    $app.querySelectorAll("[data-reativar]").forEach((b) => (b.onclick = () => reativar(b.dataset.reativar)));
    $app.querySelectorAll("[data-detalhes]").forEach((b) => (b.onclick = () => { const p = b.dataset.detalhes; st.abertos.has(p) ? st.abertos.delete(p) : st.abertos.add(p); desenhar(); }));
    $app.querySelectorAll("[data-abrir-info]").forEach((b) => (b.onclick = () => abrirInfoNoCelular(b.dataset.abrirInfo)));
    $app.querySelectorAll("[data-ir]").forEach((b) => (b.onclick = () => { st.filtro = "todos"; desenhar(); document.querySelector(`[data-app="${b.dataset.ir}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" }); }));
    on("btnMarcarTodos", () => { visiveis().forEach((a) => st.marcados.add(a.pacote)); desenhar(); });
    on("btnDesmarcar", () => { st.marcados.clear(); desenhar(); });
  }
  function atualizarBarra() {
    const n = st.marcados.size, el = document.getElementById("barraAcao");
    if (!el) return;
    el.querySelector("b").textContent = `${n} ${n === 1 ? "selecionado" : "selecionados"}`;
    el.querySelectorAll("button.btn").forEach((b) => (b.disabled = !n || st.ocupado));
  }
  function visiveis() {
    if (st.filtro === "suspeitos") return suspeitos();
    if (st.filtro === "desativados") return st.apps.filter((a) => a.desativado);
    return st.apps;
  }
  const NIVEL = { alto: ["Perigoso", "alto"], medio: ["Suspeito", "medio"], info: ["Fora da loja", "info"], ok: ["OK", "ok"], confiavel: ["Você confia", "ok"] };
  function listaHtml() {
    const s = suspeitos(), alto = s.filter((a) => a.nivel === "alto").length;
    const lista = visiveis();
    const n = st.marcados.size;
    return `<section class="cartao">
      <div class="resumo">
        <div class="kpi alto"><b>${alto}</b><small>perigosos</small></div>
        <div class="kpi medio"><b>${s.length - alto}</b><small>suspeitos</small></div>
        <div class="kpi"><b>${st.apps.length}</b><small>apps instalados</small></div>
      </div>
      <div class="filtros">
        <button data-filtro="suspeitos" class="${st.filtro === "suspeitos" ? "ativo" : ""}">Suspeitos (${s.length})</button>
        <button data-filtro="todos" class="${st.filtro === "todos" ? "ativo" : ""}">Todos (${st.apps.length})</button>
        ${st.desativados.size ? `<button data-filtro="desativados" class="${st.filtro === "desativados" ? "ativo" : ""}">Desativados (${st.apps.filter((a) => a.desativado).length})</button>` : ""}
      </div>
      <p class="nota">Apps de empresas grandes vindos da loja (Samsung, Google, Mercado Livre, Facebook, bancos…) ficam de fora — a não ser que sejam clones instalados por fora. Já vêm marcados os perigosos e os de limpeza, antivírus, bateria, lanterna, QR Code e PDF. <b>Desmarque o que você instalou de propósito</b> ou toque em “Confio”.</p>
      <div class="base-virus ${st.baseConsultada && st.baseConsultada.achados ? "ruim" : ""}">${ic("shield-alert")}
        <span>${st.baseConsultada ? (st.baseConsultada.achados ? `<b>${st.baseConsultada.achados} ${st.baseConsultada.achados === 1 ? "vírus conhecido encontrado" : "vírus conhecidos encontrados"}</b> em ${st.baseConsultada.total} apps consultados.`
          : `<b>Nenhum vírus conhecido</b> nos ${st.baseConsultada.total} apps consultados na MalwareBazaar.`) : `Confira os apps numa base mundial de vírus (MalwareBazaar). Apps de empresas conhecidas ficam de fora.`}</span>
        <button class="btn" id="btnBase" ${st.ocupado ? "disabled" : ""}>${ic("search")}${st.baseConsultada ? "Consultar de novo" : "Consultar base de vírus"}</button></div>
      <div class="sel-rapida"><button class="link" id="btnMarcarTodos">Marcar todos da lista</button><button class="link" id="btnDesmarcar">Desmarcar todos</button></div>
      <div class="apps">${lista.length ? lista.map(appHtml).join("") : `<p class="vazio">${st.filtro === "suspeitos" ? "Nenhum app suspeito encontrado 🎉" : "Nada aqui."}</p>`}</div>
      <div class="barra-acao" id="barraAcao"><b>${n} ${n === 1 ? "selecionado" : "selecionados"}</b>
        ${cfgAtual().acaoPadrao === "remover"
          ? `<button class="btn" id="btnDesativar" ${!n || st.ocupado ? "disabled" : ""}>${ic("ban")}Desativar</button>
             <button class="btn perigo" id="btnRemover" ${!n || st.ocupado ? "disabled" : ""}>${ic("trash-2")}Remover</button>`
          : `<button class="btn" id="btnRemover" ${!n || st.ocupado ? "disabled" : ""}>${ic("trash-2")}Remover</button>
             <button class="btn primario" id="btnDesativar" ${!n || st.ocupado ? "disabled" : ""}>${ic("ban")}Desativar</button>`}</div>
    </section>`;
  }
  function appHtml(a) {
    const [rot, cls] = NIVEL[a.nivel] || NIVEL.ok;
    return `<div class="app ${cls}" data-app="${esc(a.pacote)}">
      <label class="marca-app"><input type="checkbox" data-marcar="${esc(a.pacote)}" ${st.marcados.has(a.pacote) ? "checked" : ""} aria-label="Selecionar ${esc(a.nome)}"><i></i></label>
      <div class="app-txt">
        <div class="app-nome"><b>${esc(a.nome)}</b><span class="nivel ${cls}">${rot}</span>${a.desativado ? `<span class="nivel info">Desativado</span>` : ""}</div>
        <small class="pacote">${esc(a.pacote)}${a.loja ? ` · ${esc(a.loja)}` : ""}${a.instalado ? ` · instalado em ${dataBR(a.instalado)}` : ""}</small>
        ${a.motivos.length ? `<ul class="motivos">${a.motivos.map((m) => `<li class="${m.nivel}">${esc(m.t)}</li>`).join("")}</ul>` : ""}
        ${st.abertos.has(a.pacote) ? detalhesHtml(a) : ""}
      </div>
      <div class="app-acoes">
        <button class="mini ${st.confiaveis.has(a.pacote) ? "ativo" : ""}" data-confio="${esc(a.pacote)}" title="Marcar como confiável">${ic("thumbs-up")}${st.confiaveis.has(a.pacote) ? "Confiável" : "Confio"}</button>
        <button class="mini ${st.abertos.has(a.pacote) ? "ativo" : ""}" data-detalhes="${esc(a.pacote)}">${ic("info")}Detalhes</button>
        ${a.desativado ? `<button class="mini" data-reativar="${esc(a.pacote)}">${ic("rotate-ccw")}Reativar</button>` : ""}
      </div></div>`;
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
    return `<div class="detalhes">
      <dl>
        <dt>Pacote</dt><dd>${esc(a.pacote)}</dd>
        ${a.versao ? `<dt>Versão</dt><dd>${esc(a.versao)}</dd>` : ""}
        <dt>Origem</dt><dd>${esc(a.loja || "Fora da loja")}${a.instalador ? ` <small>(${esc(a.instalador)})</small>` : ""}</dd>
        ${a.instalado ? `<dt>Instalado em</dt><dd>${dataBR(a.instalado)}${a.deFabrica ? " <small>(data padrão de app de fábrica — não é a data real)</small>" : ""}</dd>` : ""}
        ${a.atualizado ? `<dt>Última atualização</dt><dd>${dataBR(a.atualizado)}</dd>` : ""}
        ${a.apk ? `<dt>Arquivo</dt><dd><small>${esc(a.apk)}</small></dd>` : ""}
        ${a.hash ? `<dt>SHA-256</dt><dd><small>${esc(a.hash)}</small> ${a.virus ? `<b class="txt-ruim">— vírus: ${esc(a.virus.assinatura || "conhecido")}</b>` : "<small>(não está na base de vírus)</small>"}</dd>` : ""}
      </dl>
      ${importantes.length ? `<p class="det-tit">O que ele pode fazer</p><ul class="perms">${importantes.map((x) => `<li>${esc(NOMES_PERM[x])}</li>`).join("")}</ul>` : ""}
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
      st.baseConsultada = { total: hashes.length, achados: n, em: new Date() };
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
    return `<section class="cartao resultado">
      <div class="cab">${ic("circle-check")}<h2>${r.ok.length} ${r.ok.length === 1 ? "app" : "apps"} ${verbo}</h2><button class="btn-icone" id="btnFecharRes" aria-label="Fechar">${ic("x")}</button></div>
      ${r.admin.length ? `<div class="alerta">${ic("triangle-alert")}<div><b>${r.admin.length} ${r.admin.length === 1 ? "app é" : "apps são"} administrador do dispositivo</b> e o Android não deixa remover assim: ${r.admin.map((a) => esc(a.nome)).join(", ")}.
        <br>Abra a tela abaixo no celular, desmarque o app e depois tente remover de novo. Se não der, a saída mais segura é a <b>restauração de fábrica</b>.
        <button class="btn" id="btnAdmins">${ic("settings")}Abrir tela de administradores no celular</button></div></div>` : ""}
      ${r.falha.length ? `<div class="alerta">${ic("info")}<div><b>Não deu certo com ${r.falha.length}:</b><ul>${r.falha.map((f) => `<li>${esc(f.a.nome)} — ${esc(f.out || "sem resposta")}</li>`).join("")}</ul>
        Alguns apps de fábrica não podem ser mexidos. Tente <b>Desativar</b> no lugar de Remover.</div></div>` : ""}
      <p class="nota">Dica: depois de limpar, reinicie o celular e faça uma nova varredura.</p></section>`;
  }
  function flagraHtml() {
    const f = st.flagra;
    const linhas = f.pacs.map((p) => {
      const a = st.apps.find((x) => x.pacote === p);
      return `<li>${a ? `<b>${esc(a.nome)}</b> <small>${esc(p)}</small> <span class="nivel ${(NIVEL[a.nivel] || NIVEL.ok)[1]}">${(NIVEL[a.nivel] || NIVEL.ok)[0]}</span> <button class="link" data-ir="${esc(p)}">ver na lista</button>`
        : `<b>${esc(p)}</b> <small>${st.apps.length ? "app do sistema, de fábrica ou já removido" : "faça a varredura para ver detalhes"}</small>`}</li>`;
    }).join("");
    return `<section class="cartao" id="cardFlagra">
      <div class="cab">${ic("crosshair")}<h2>Quem estava na tela agora</h2><button class="btn-icone" id="btnFecharFlagra" aria-label="Fechar">${ic("x")}</button></div>
      ${f.pacs.length ? `<p class="nota">O primeiro da lista é o que estava aberto no momento; os outros são os últimos usados. Se a propaganda estava na tela, o culpado costuma ser o primeiro que não é um app que você abriu.</p><ol class="flagra">${linhas}</ol>`
        : `<p class="nota">Não havia nenhum app na frente (só a tela inicial). Toque em “Pegar no flagra” <b>enquanto a propaganda estiver aparecendo</b>.</p>`}
    </section>`;
  }
  function historicoHtml() {
    if (!st.historico.length) return `<div class="cab">${ic("history")}<h2>Histórico</h2></div><p class="vazio">As varreduras aparecem aqui.</p>`;
    return `<div class="cab">${ic("history")}<h2>Histórico</h2></div><div class="hist">${st.historico.map((h) => {
      const r = h.resumo || {}, ac = r.acoes || [];
      const rem = ac.filter((x) => x.acao === "remover").length, des = ac.filter((x) => x.acao === "desativar").length, cache = ac.find((x) => x.acao === "cache");
      return `<div class="hist-linha"><b>${esc(h.aparelho || "Celular")}</b><small>${new Date(h.criado_em).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })} · Android ${esc(h.android || "")}</small>
        <span>${r.alto || 0} perigosos · ${r.medio || 0} suspeitos${rem ? ` · ${rem} removidos` : ""}${des ? ` · ${des} desativados` : ""}${cache ? ` · cache limpo` : ""}${(() => { const b = ac.filter((x) => x.acao === "base").pop(); return b ? ` · base de vírus: ${b.virus ? b.virus + " encontrado(s)" : "limpo"}` : ""; })()}${(() => { const f = ac.filter((x) => x.acao === "apagar_arquivos").reduce((t, x) => t + (x.apagados || 0), 0); return f ? ` · ${f} arquivo(s) APK apagado(s)` : ""; })()}</span></div>`;
    }).join("")}</div>`;
  }
  function desenharHistorico() { const el = document.getElementById("historico"); if (el) el.innerHTML = historicoHtml(); }

  iniciar();
})();
