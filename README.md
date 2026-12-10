# Verdant — site semanal

Aplicação Node.js do site da Verdant Curitiba, preparada para publicação pela integração GitHub da Hostinger.

## Publicar pela Hostinger

Conecte o repositório `n7f7k4jjyn-ops/nbfgrupo` usando a branch `agenda-semana-nova-2026-10-06`. O app está na raiz dessa branch.

Configuração da aplicação:

- Framework: **Other**
- Versão do Node.js: **22.x**
- Arquivo de entrada: `server.js`
- Comando de inicialização: `npm start`
- Comando de build: nenhum
- Diretório de saída: deixar em branco

O `package.json` já define o comando de inicialização e a versão do Node. A Hostinger fornece a variável `PORT`; o servidor usa essa porta automaticamente. Depois do primeiro deploy, pushes nessa branch podem disparar novos deploys pela integração GitHub.

## Painel e backup na homologação

Use a branch `preview/verdant-admin` no site de homologação. Configure `ADMIN_ORIGIN` com a origem HTTPS do painel, sem caminho, e `ADMIN_PASSWORD` nas variáveis de ambiente da Hostinger. A instalação atual em `scpadmin.verdantcwb.com` mantém a leitura da agenda e das artes já cadastradas.

Para habilitar **Visão geral → Fazer backup no Google Drive**, configure `DRIVE_BACKUP_FOLDER_ID`, `DRIVE_CLIENT_ID`, `DRIVE_CLIENT_SECRET` e `DRIVE_REFRESH_TOKEN` na Hostinger. Habilite a Drive API no projeto do cliente OAuth e use uma conta com acesso de escrita à pasta. A pasta precisa estar acessível ao aplicativo OAuth, inclusive se você usar o escopo `drive.file`. O painel exibe o link do arquivo quando o Google confirma o upload.

Faça um backup antes de trocar o domínio ou reinstalar o app. Cada arquivo `.json.gz` inclui a agenda completa e as imagens enviadas ao painel. Sessões, senhas e chaves ficam fora do arquivo. Na Hostinger, o app usa a agenda e as artes locais para servir o site. O arquivo temporário usado no envio é apagado ao final.

Para recuperar o conteúdo, descompacte o arquivo e grave o campo `events` em `events.json`. Decodifique o campo `base64` de cada item de `media` para um arquivo com seu respectivo `name`, dentro de `uploads/`. Prepare os arquivos em uma pasta vazia. Depois aponte `DATA_DIR` para essa pasta ou importe os arquivos operacionais antes de iniciar o painel.

## Rodar localmente

Requer Node.js 22:

```sh
npm ci
npm start
```

Acesse `http://localhost:3000`.

## Estrutura

- `public/index.html`: página inicial e agenda semanal.
- `public/listas/index.html`: página de listas.
- `public/politica-de-privacidade.html`, `public/termos-de-uso.html` e `public/exclusao-de-dados.html`: páginas legais.
- `public/assets/`: logos e artes utilizadas pelo site.
- `server.js`: servidor HTTP e ponto de entrada do painel.

Nas atualizações semanais, preserve o fluxo do site e adapte o tema à arte principal da semana. Inclua artes e dados de outros dias somente quando forem fornecidos; caso contrário, mantenha “Em breve”.
