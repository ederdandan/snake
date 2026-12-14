# Serpente Arena

Jogo de cobrinha em arena 360° (PWA, sem build): mundo infinito sem bordas,
arenas competitivas solo, 2v2 e 3v3, modo Clássico Nokia de grade 19×19, bots até o nível Insano, 7 temas
(incluindo Nokia 3310 e Caderno), 7 espécies (2 desbloqueáveis), obstáculos,
6 itens especiais, estatísticas locais e missões do dia.

**Jogar:** https://ederdandan.github.io/snake/ — também está no
[Game Center](https://ederdandan.github.io/game-center/), com login único.

## Modo Infinito

Não tem fim de partida: quem morre renasce com escudo e massa inicial —
anfitrião, convidado ou solo — e os demais seguem jogando. Onda e recorde
são individuais. A sessão dura enquanto os jogadores quiserem; só sai quem
sair pelo menu de pausa.

## Modo Clássico Nokia

Cobrinha de grade 19×19 no visual LCD verde, solo: maçã, velocidade que
sobe a cada maçã, recorde próprio e alternância entre "parede mata" e
"atravessa a parede" (botão na aba Jogar). Controles por swipe, botões na
tela ou setas/WASD. Maçãs contam para as estatísticas e missões do dia, e
a espécie escolhida muda os tons da cobra.

## Online

Salas de até 6 pessoas por código de 4 letras, link ou QR code (PeerJS,
sem servidor próprio). O anfitrião simula o mundo; convidados preveem a
própria cobra e interpolam as demais (snapshots a 30 Hz em canal rápido).

Os jogadores também se conectam entre si (malha) e todos conhecem a lista
da sala. Se o anfitrião sair ou fechar o app, o próximo jogador assume a
simulação e o código da sala na hora — a partida continua para quem ficou,
e quem entrar depois pelo mesmo link cai no novo anfitrião. Quem entra no
meio da partida já entra jogando; quem some e volta reassume a própria
cobra. Formato, dificuldade e perigos são escolhidos pelo anfitrião e
aparecem para todos na aba Sala, junto com a lista de jogadores e o
"Estou pronto".

## Controles

- Celular: arraste para guiar 360° (joystick flutuante), botão Turbo
  (lado configurável), duplo toque ou segundo dedo para acelerar.
- Desktop: mouse para guiar, clique/Espaço para turbo, WASD/setas guiam,
  Q/E giram a direção, P/Esc pausa. Gamepad também funciona.
- Ajustes na aba Visual: zona morta do joystick, volume, lado do Turbo e
  movimento reduzido.

## Desenvolvimento

Um único `index.html` (HTML + CSS + JS), `manifest.json`, `sw.js` e ícones.
Ao publicar uma nova versão, aumente `CACHE_VERSION` em `sw.js` e
`APP_VERSION` no `index.html`.

Teste multiplayer sem navegador (sobe várias instâncias reais do jogo
ligadas por um PeerJS falso, com latência e perda de pacotes):

```sh
npm test
```

Ele cobre morte individual no Infinito, entrada tardia, retorno de quem
sumiu, sala cheia, migração de anfitrião (saída voluntária e fechamento
do app), rede ruim, tentativa de teleporte, cores dos times e modo clássico (comer, parede que mata e atravessar).
