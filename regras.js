/* Limpa Celular — leitura das respostas do celular e regras de risco (sem tela, testável à parte) */
(function (raiz) {
  "use strict";

  // Lojas oficiais (Google e fabricantes). Fora disso = instalado por APK, navegador, WhatsApp etc.
  const LOJAS = {
    "com.android.vending": "Play Store",
    "com.google.android.feedback": "Play Store",
    "com.sec.android.app.samsungapps": "Galaxy Store (Samsung)",
    "com.huawei.appmarket": "AppGallery (Huawei)",
    "com.xiaomi.market": "GetApps (Xiaomi)",
    "com.xiaomi.mipicks": "GetApps (Xiaomi)",
    "com.heytap.market": "App Market (Oppo/Realme)",
    "com.oppo.market": "App Market (Oppo)",
    "com.vivo.appstore": "V-Appstore (Vivo)",
    "com.amazon.venezia": "Amazon Appstore",
    "com.motorola.ccc.ota": "Motorola",
    "com.lenovo.leos.appstore": "Lenovo",
    "com.transsion.phonemaster": "Transsion",
  };
  const INSTALADORES_MANUAIS = /packageinstaller|^null$|^$/;
  // Apps oficiais do fabricante que instalam complementos (ex: Galaxy Wearable instala o app dos Galaxy Buds)
  const INSTALADOR_OFICIAL = /^(com\.samsung\.|com\.sec\.|com\.google\.android\.(?!packageinstaller)|com\.miui\.|com\.xiaomi\.|com\.huawei\.|com\.hihonor\.|com\.oppo\.|com\.heytap\.|com\.coloros\.|com\.vivo\.|com\.motorola\.|com\.lge\.|com\.oneplus\.|com\.sonymobile\.)/;
  // Pacotes com o prefixo do fabricante: no máximo "suspeito" (só um clone óbvio passa disso)
  const FABRICANTE = /^(com\.samsung|com\.sec|com\.google|com\.android\.(vending|chrome)|com\.miui|com\.xiaomi|com\.huawei|com\.hihonor|com\.oppo|com\.heytap|com\.coloros|com\.vivo|com\.motorola|com\.lge|com\.oneplus|com\.sonymobile)\./;

  // Apps oficiais que golpistas costumam imitar: se o nome do pacote lembra um deles mas não é o oficial
  // e veio de fora da loja, é clone.
  const IMITADOS = [
    ["Play Store", /play.?store|playstore|google.?play|vending/, ["com.android.vending"]],
    ["WhatsApp", /whats.?app|gbwhats|fmwhats|yowhats|wa\.?plus|whatsapp/, ["com.whatsapp", "com.whatsapp.w4b"]],
    ["Google / Chrome", /(^|\.)(chrome|google)(\.|$)/, []],
    ["YouTube", /youtube|you.?tube/, ["com.google.android.youtube"]],
    ["Instagram", /instagram|insta(gram)?.?plus|gbinsta/, ["com.instagram.android", "com.instagram.lite"]],
    ["Facebook", /facebook|fb.?lite/, ["com.facebook.katana", "com.facebook.lite", "com.facebook.orca", "com.facebook.mlite"]],
    ["Telegram", /telegram/, ["org.telegram.messenger", "org.telegram.messenger.web", "org.thunderdog.challegram"]],
    ["Configurações / Sistema", /(^|\.)settings(\.|$)|system.?update|systemupdate|firmware|android.?update|update.?service|software.?update/, []],
    ["Banco", /(^|\.)(nubank|itau|bradesco|santander|caixa|bancodobrasil|picpay|mercadopago|pagbank|pagseguro|c6bank)(\.|$)/, [
      "com.nu.production", "com.itau", "com.itau.pf", "br.com.bradesco", "com.santander.app", "br.com.gabba.Caixa", "br.gov.caixa.tem",
      "br.com.bb.android", "br.com.intermedium", "com.picpay", "com.mercadopago.wallet", "br.com.uol.ps.myaccount", "com.c6bank.app", "br.com.neon"]],
  ];

  // Tipos de app que o usuário pediu para tratar como suspeitos (e os que costumam vir de propaganda)
  // Os culpados clássicos de propaganda fora do app (adware): contam mesmo vindos da loja
  const CATEGORIAS = [
    { k: "limpeza", nome: "App de limpeza / acelerador / economia de bateria", re: /clean|cleaner|junk|booster|boost|speed.?up|optimi[sz]|phone.?master|cpu.?cool|cooler|battery|bateria|power.?(saver|doctor|master)|ram.?(clean|boost)|memory.?clean|limpa|faxina|acelera/, forte: true },
    { k: "antivirus", nome: "Antivírus / \"segurança\"", re: /antivirus|anti.?virus|virus|mobile.?security|total.?security|security.?master|safe.?security|max.?security|protector|defender/, forte: true },
    { k: "lanterna", nome: "Lanterna", re: /flash.?light|lanterna|torch|led.?light/, forte: true },
    { k: "qr", nome: "Leitor de QR Code", re: /qr.?(code|scan|reader)|qrcode|barcode|scanner.?qr/, forte: true },
    { k: "pdf", nome: "Leitor de PDF / documentos", re: /pdf|(^|\.)reader(\.|$)|document.?reader|doc.?reader|docs.?reader|office.?reader|all.?reader|file.?reader|word.?reader/, forte: true },
    // estes só pesam quando o app veio de fora da loja
    { k: "propaganda", nome: "Tipo comum de app que vem de propaganda", re: /wallpaper|papel.?de.?parede|launcher|vpn|weather|clima|ringtone|keyboard.?theme|emoji.?keyboard|theme|downloader|video.?download|music.?download|mp3|wi.?fi.?(master|key|password)|free.?(fire|diamond|coins|gift)|diamante|recarga|horoscop|compass|magnifier|lock.?screen|charging|prank/, forte: false },
  ];

  // Empresas grandes e conhecidas: vindo da loja oficial, nunca entram como suspeitas (clones vindos de fora continuam sendo pegos)
  const EMPRESAS = /^(com\.(samsung|sec|google|android\.(vending|chrome)|facebook|instagram|whatsapp|meta|mercadolibre|mercadopago|microsoft|skype|linkedin|amazon|netflix|spotify|disney|hbo|globo|ubercab|uber|waze|zhiliaoapp|ss\.android|bytedance|twitter|x\.android|snapchat|pinterest|discord|shopee|einnovation|alibaba|aliexpress|adobe|dropbox|motorola|lenovo|xiaomi|miui|mi\.|huawei|hihonor|oppo|coloros|heytap|realme|oneplus|vivo|lge|lg|sony|nu|itau|picpay|c6bank|santander|bradesco|paypal|ifood|rappi|nubank|magazineluiza|luizalabs|americanas|b2w|kabum|olx|whatsapp\.w4b|zoom|cisco|teams|truecaller|waze|booking|airbnb|tripadvisor|duolingo|canva|cainiao|temu|shein|zzkko|sheinapp|nike|netshoes|claro|vivo\.|tim|oi)\.|com\.(itau|nu\.production|picpay|nubank|whatsapp|instagram\.android|zhiliaoapp\.musically)$|br\.com\.|br\.gov\.|org\.telegram\.|org\.mozilla\.|tv\.twitch\.|com\.opera\.)/;

  const PERM = {
    SMS: /android\.permission\.(READ_SMS|RECEIVE_SMS|SEND_SMS|RECEIVE_MMS|RECEIVE_WAP_PUSH)\b/,
    BOOT: /android\.permission\.RECEIVE_BOOT_COMPLETED\b/,
    CONTATOS: /android\.permission\.READ_CONTACTS\b/,
    LIGACOES: /android\.permission\.(READ_CALL_LOG|CALL_PHONE|PROCESS_OUTGOING_CALLS|ANSWER_PHONE_CALLS)\b/,
    INSTALAR: /android\.permission\.REQUEST_INSTALL_PACKAGES\b/,
    SOBREPOR: /android\.permission\.SYSTEM_ALERT_WINDOW\b/,
    TODOS_APPS: /android\.permission\.QUERY_ALL_PACKAGES\b/,
    CAMERA: /android\.permission\.CAMERA\b/,
    MICROFONE: /android\.permission\.RECORD_AUDIO\b/,
    LOCAL: /android\.permission\.ACCESS_(FINE|BACKGROUND)_LOCATION\b/,
  };

  // ---- leitura das respostas ----
  function lerPacotes(txt) {
    // "package:/data/app/~~x/com.a-y/base.apk=com.a  installer=com.android.vending uid:10234"
    const lista = [];
    for (const l of String(txt).split(/\r?\n/)) {
      const m = l.match(/^package:(?:(.*\.apk)=)?([A-Za-z0-9_.]+)(.*)$/);
      if (!m) continue;
      const resto = m[3] || "";
      const inst = (resto.match(/installer=(\S+)/) || [])[1] || "";
      lista.push({ pacote: m[2], apk: m[1] || "", instalador: inst === "null" ? "" : inst, uid: (resto.match(/uid:(\d+)/) || [])[1] || "" });
    }
    return lista;
  }
  const lerListaSimples = (txt) => String(txt).split(/\r?\n/).map((l) => l.replace(/^package:/, "").trim()).filter((l) => /^[A-Za-z0-9_.]+$/.test(l));
  function lerComIcone(txt) {
    const s = new Set();
    for (const l of String(txt).split(/\r?\n/)) { const m = l.trim().match(/^([A-Za-z0-9_.]+)\/[A-Za-z0-9_.$]+/); if (m) s.add(m[1]); }
    return s;
  }
  function lerComponentes(txt) { // "pkg/cls:pkg2/cls2"
    const s = new Set();
    String(txt || "").split(/[:\n]/).forEach((c) => { const m = c.trim().match(/^([A-Za-z0-9_.]+)\//); if (m) s.add(m[1]); });
    return s;
  }
  function lerAdmins(txt) {
    const s = new Set();
    for (const m of String(txt).matchAll(/ComponentInfo\{([A-Za-z0-9_.]+)\//g)) s.add(m[1]);
    return s;
  }
  function lerDumpsys(txt) { // blocos "@@PKG pacote" seguidos das linhas do dumpsys
    const por = {};
    let atual = null;
    for (const l of String(txt).split(/\r?\n/)) {
      const m = l.match(/^@@PKG (\S+)/);
      if (m) { atual = por[m[1]] = { perms: new Set(), instalado: "", atualizado: "", versao: "", oculto: false }; continue; }
      if (!atual) continue;
      const p = l.match(/(android\.permission\.[A-Z_]+|com\.android\.[a-z.]+permission\.[A-Z_]+): granted=true/);
      if (p) atual.perms.add(p[1]);
      const req = l.match(/^\s+(android\.permission\.(?:SYSTEM_ALERT_WINDOW|REQUEST_INSTALL_PACKAGES|QUERY_ALL_PACKAGES))\s*$/);
      if (req) atual.perms.add(req[1]);
      let x;
      if ((x = l.match(/firstInstallTime=([\d-]+ [\d:]+)/))) atual.instalado = x[1];
      if ((x = l.match(/lastUpdateTime=([\d-]+ [\d:]+)/))) atual.atualizado = x[1];
      if ((x = l.match(/versionName=(\S+)/)) && !atual.versao) atual.versao = x[1];
    }
    return por;
  }
  function lerArmazenamento(txt) { // df -k /data
    const l = String(txt).trim().split(/\r?\n/).pop() || "";
    const c = l.trim().split(/\s+/);
    const n = c.map(Number);
    if (c.length >= 4 && n[1] > 0) return { totalKb: n[1], usadoKb: n[2], livreKb: n[3] };
    return null;
  }
  function lerFoco(txt) { // pacote em primeiro plano agora + recentes
    const pacs = [];
    for (const m of String(txt).matchAll(/(?:mCurrentFocus|mFocusedApp|ResumedActivity|topResumedActivity|realActivity|baseIntent)[^\n]*?\b([a-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+)\//g))
      if (!pacs.includes(m[1])) pacs.push(m[1]);
    return pacs;
  }

  // ---- nome amigável a partir do pacote ----
  const IGNORAR = new Set(["com", "br", "org", "net", "app", "apps", "android", "mobile", "io", "co", "me", "free", "pro", "lite", "www", "inc", "ltd", "the", "studio", "studios", "games", "dev", "main"]);
  function nomeAmigavel(pacote) {
    const partes = pacote.split(".").filter((p) => !IGNORAR.has(p.toLowerCase()) && p.length > 1);
    const base = (partes.length ? partes.slice(-2) : [pacote.split(".").pop()]).join(" ");
    return base.replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\b\w/g, (c) => c.toUpperCase());
  }

  const ORIGENS = { "com.android.chrome": "baixado pelo Chrome", "com.whatsapp": "recebido pelo WhatsApp", "com.whatsapp.w4b": "recebido pelo WhatsApp Business",
    "org.telegram.messenger": "recebido pelo Telegram", "com.google.android.gm": "anexo do Gmail", "com.sec.android.app.sbrowser": "baixado pelo navegador Samsung",
    "com.android.shell": "instalado por cabo (ADB)", "adb": "instalado por cabo (ADB)" };
  const origem = (inst) => !inst || INSTALADORES_MANUAIS.test(inst) ? "por arquivo APK" : ORIGENS[inst] || `por ${inst}`;

  // ---- avaliação de risco ----
  // Devolve { nivel: "alto" | "medio" | "info" | "ok" | "confiavel", motivos: [{t, nivel}], categoria, preMarcar }
  function avaliar(app, ctx) {
    const p = app.pacote, pl = p.toLowerCase();
    const motivos = [];
    const add = (t, nivel) => motivos.push({ t, nivel });
    const info = (ctx.dumps && ctx.dumps[p]) || { perms: new Set() };
    // App que veio instalado de fábrica: sem instalador e com a data padrão das imagens de fábrica (2008/2009)
    const deFabrica = !app.instalador && /^(19|200)\d|^2009/.test(info.instalado || "");
    const loja = LOJAS[app.instalador] || (deFabrica ? "Veio de fábrica" : "") ||
      (INSTALADOR_OFICIAL.test(app.instalador || "") ? `Instalado por app oficial do fabricante (${app.instalador})` : "");
    const foraDaLoja = !loja;
    const perms = [...(info.perms || [])].join(" ");
    const tem = (re) => re.test(perms);
    const oculto = ctx.comIcone && ctx.comIcone.size > 0 && !ctx.comIcone.has(p);
    const admin = ctx.admins && ctx.admins.has(p);
    const acess = ctx.acessibilidade && ctx.acessibilidade.has(p);
    const notif = ctx.notificacoes && ctx.notificacoes.has(p);
    const sobrepoe = (ctx.sobrepor && ctx.sobrepor.has(p)) || tem(PERM.SOBREPOR);
    const instala = ctx.instalarApps && ctx.instalarApps.has(p);
    const smsPadrao = ctx.smsPadrao === p;
    const boot = tem(PERM.BOOT);
    const cfg = ctx.config || {};
    const rigor = cfg.rigor || "equilibrado";
    const catLigada = (k) => !cfg.categorias || cfg.categorias[k] !== false;
    const extra = (cfg.extras || []).some((x) => x && (pl === x.toLowerCase() || pl.startsWith(x.toLowerCase().replace(/\.$/, "") + ".")));
    const empresa = extra || (!foraDaLoja && EMPRESAS.test(pl));
    let categoria = null;
    for (const c of CATEGORIAS) if (c.re.test(pl) && (c.forte || foraDaLoja || rigor === "rigoroso") && catLigada(c.k)) { categoria = c; break; }
    const base = { categoria: categoria && categoria.k, loja: loja || "", deFabrica, atualizado: info.atualizado || "", perms: [...(info.perms || [])], foraDaLoja, oculto, admin, acess, sobrepoe, instalado: info.instalado || "", versao: info.versao || "", empresa };
    if (ctx.confiaveis && ctx.confiaveis.has(p)) return { ...base, nivel: "confiavel", motivos: [], preMarcar: false };
    if (empresa) return { ...base, nivel: "ok", motivos: [], preMarcar: false };

    if (!foraDaLoja) {
      // Veio da loja oficial: só os tipos clássicos de adware são suspeitos; os acessos especiais só reforçam
      if (!categoria) {
        if (oculto && sobrepoe && boot) add("Escondido, abre por cima das telas e liga sozinho (padrão de app de propaganda)", "alto");
        else if (rigor === "rigoroso" && (acess || admin || (oculto && sobrepoe) || (sobrepoe && boot))) {
          if (acess) add("Tem acesso de Acessibilidade (consegue ler a tela e clicar sozinho)", "medio");
          if (admin) add("É administrador do dispositivo (difícil de remover)", "medio");
          if (sobrepoe) add("Pode aparecer por cima de outros apps (propagandas em tela cheia)", "medio");
          if (oculto) add("Ícone escondido (não aparece na tela de apps)", "medio");
          if (boot) add("Liga sozinho quando o celular inicia", "medio");
        }
        else return { ...base, nivel: "ok", motivos: [], preMarcar: false };
      } else {
        add(categoria.nome + " — tipo de app que mais mostra propaganda fora do app", "medio");
        if (sobrepoe) add("Pode aparecer por cima de outros apps (propagandas em tela cheia)", "alto");
        if (oculto) add("Ícone escondido (não aparece na tela de apps)", "alto");
        if (acess) add("Tem acesso de Acessibilidade (consegue ler a tela e clicar sozinho)", "alto");
        if (admin) add("É administrador do dispositivo (difícil de remover)", "alto");
        if (notif) add("Lê todas as notificações", "medio");
        if (boot && (sobrepoe || oculto)) add("Liga sozinho quando o celular inicia", "medio");
      }
    } else {
      // Fora da loja: aqui os sinais valem mais
      add(`Instalado fora da loja (${origem(app.instalador)})`, "medio");
      for (const [nome, re, oficiais] of IMITADOS) {
        if (!re.test(pl) || oficiais.includes(p)) continue;
        add(`Se passa por ${nome}, mas não é o app oficial`, "alto");
        break;
      }
      if (/^(com\.android|android)\./.test(pl)) add("Usa nome de app do sistema sem ser do sistema", "alto");
      if (admin) add("É administrador do dispositivo (difícil de remover)", "alto");
      if (acess) add("Tem acesso de Acessibilidade (consegue ler a tela e clicar sozinho)", "alto");
      if (oculto) add("Ícone escondido (não aparece na tela de apps)", "medio");
      if (sobrepoe) add("Pode aparecer por cima de outros apps (propagandas em tela cheia)", "medio");
      if (notif) add("Lê todas as notificações", "medio");
      if (instala) add("Tem permissão para instalar outros apps", "alto");
      if (smsPadrao) add("Está como app padrão de SMS", "alto");
      if (tem(PERM.SMS)) add("Lê ou envia SMS", "alto");
      if (tem(PERM.LIGACOES)) add("Acessa ligações", "medio");
      if (boot && (oculto || sobrepoe)) add("Liga sozinho quando o celular inicia", "medio");
      if (oculto && sobrepoe) add("Combinação típica de app de propaganda: escondido e abre por cima das telas", "alto");
      if (categoria) add(categoria.nome, "medio");
    }

    const recente = info.instalado && ctx.hoje && (Date.parse(ctx.hoje) - Date.parse(info.instalado.slice(0, 10))) / 864e5 <= 7;
    if (recente) add("Instalado nos últimos 7 dias", "medio");

    let nivel = motivos.some((m) => m.nivel === "alto") ? "alto" : "medio";
    if (nivel === "alto" && FABRICANTE.test(pl) && !motivos.some((m) => /^Se passa por/.test(m.t))) nivel = "medio";
    // fora da loja sem nenhum outro sinal: só informa (muita gente instala APK de propósito)
    if (foraDaLoja && nivel === "medio" && motivos.filter((m) => !/^Instalado (fora da loja|nos últimos)/.test(m.t)).length === 0) nivel = "info";
    // "Só perigosos": o que seria só suspeito não entra na lista
    if (rigor === "perigosos" && nivel === "medio") nivel = "info";
    const preMarcar = nivel === "alto" || (nivel === "medio" && (!!categoria || (rigor === "rigoroso" && foraDaLoja)));
    return { ...base, nivel, motivos, preMarcar };
  }

  const API = { LOJAS, CATEGORIAS, EMPRESAS, lerPacotes, lerListaSimples, lerComIcone, lerComponentes, lerAdmins, lerDumpsys, lerArmazenamento, lerFoco, nomeAmigavel, avaliar };
  raiz.Regras = API;
  if (typeof module !== "undefined") module.exports = API;
})(typeof window !== "undefined" ? window : globalThis);
