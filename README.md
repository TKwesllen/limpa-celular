# Limpa Celular

Site para varrer e limpar celulares Android ligados por cabo USB, direto do navegador (Chrome ou Edge, no PC ou em outro celular com cabo OTG).

- Conecta pelo ADB usando WebUSB (biblioteca [Tango / ya-webadb](https://github.com/yume-chan/ya-webadb), licença MIT — arquivo `adb.js`).
- Marca apps perigosos e suspeitos: instalados fora da loja, ícone escondido, administrador do dispositivo, acessibilidade, sobreposição de tela, SMS, clones de apps conhecidos, apps de limpeza/antivírus/PDF e tipos comuns de app de propaganda.
- Remove ou desativa os apps escolhidos, limpa o cache de todos os apps e mostra qual app abriu uma propaganda ("Pegar no flagra").
- Histórico e lista de apps confiáveis ficam no Supabase (tabelas `limpeza_*`, com RLS por usuário).

Requisitos no celular: Opções do desenvolvedor → Depuração USB ligada, tela desbloqueada e tocar em "Permitir" quando conectar.
