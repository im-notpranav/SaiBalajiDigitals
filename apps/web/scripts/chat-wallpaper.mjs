// Draws the pictures behind the staff chat, src/assets/chat-wallpaper-{light,dark}.svg, after the
// owner's own artwork (2026-12-28): print shop tools among ribbons, leaves and dots, with the
// company logo on the van. Everything is laid out on a square whose edges meet: what leaves on one
// side comes back on the other, so the repeat never shows as a line.
// Run from anywhere: node apps/web/scripts/chat-wallpaper.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SIZE = 1254;
const THEMES = {
  light: { paper: "#e7f5fd", ink: "#8cc0e6", blue: "#5db4ec", orange: "#ffc65c", logo: 0.85 },
  dark: { paper: "#071928", ink: "#25455f", blue: "#1d6ea6", orange: "#a87722", logo: 0.8 },
};

let seed = 41;
/** The same numbers on every run, so the file changes only when the drawing does. */
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const between = (a, b) => a + random() * (b - a);
const n = (x) => String(Math.round(x * 10) / 10);
const rad = (deg) => (deg * Math.PI) / 180;

/* ---------------------------------------------------------------- shapes */

const path = (d, more = "") => `<path d="${d}"${more}/>`;
const line = (d) => path(d, ' fill="none"');
const circle = (x, y, r) => `<circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}"/>`;
const oval = (x, y, rx, ry, turn = 0) =>
  `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}"${turn ? ` transform="rotate(${turn} ${x} ${y})"` : ""}/>`;
const box = (x, y, w, h, r = 0) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}"${r ? ` rx="${r}"` : ""}/>`;
const at = (x, y, turn, inner) =>
  `<g transform="translate(${n(x)} ${n(y)})rotate(${n(turn)})">${inner}</g>`;
/** A bar with two edges: a wide line with a narrower one of paper on it. */
const bar = (d, w) =>
  `<path d="${d}" fill="none" stroke-width="${w + 4}"/><path d="${d}" fill="none" stroke="PAPER" stroke-width="${w - 4}"/>`;
const rays = (x, y, from, to, start, end, count) =>
  line(
    Array.from({ length: count }, (_, i) => {
      const a = rad(start + ((end - start) * i) / (count - 1));
      return `M${n(x + Math.cos(a) * from)} ${n(y + Math.sin(a) * from)}L${n(x + Math.cos(a) * to)} ${n(y + Math.sin(a) * to)}`;
    }).join(""),
  );
/** A smooth line through the points. */
function smooth(p, closed = false) {
  const g = (i) =>
    closed ? p[(i + p.length) % p.length] : p[Math.max(0, Math.min(p.length - 1, i))];
  let d = `M${n(p[0][0])} ${n(p[0][1])}`;
  for (let i = 0; i < p.length - (closed ? 0 : 1); i++) {
    const [a, b, c, e] = [g(i - 1), g(i), g(i + 1), g(i + 2)];
    d += `C${n(b[0] + (c[0] - a[0]) / 6)} ${n(b[1] + (c[1] - a[1]) / 6)} ${n(c[0] - (e[0] - b[0]) / 6)} ${n(c[1] - (e[1] - b[1]) / 6)} ${n(c[0])} ${n(c[1])}`;
  }
  return d + (closed ? "Z" : "");
}
const star = (r, inner, points = 5) =>
  Array.from({ length: points * 2 }, (_, i) => {
    const a = rad(-90 + (180 / points) * i);
    const q = i % 2 ? inner : r;
    return `${i ? "L" : "M"}${n(Math.cos(a) * q)} ${n(Math.sin(a) * q)}`;
  }).join("") + "Z";
const drop = (h) =>
  `M0 ${-h}C${n(h * 0.3)} ${n(-h * 0.4)} ${n(h * 0.62)} 0 ${n(h * 0.62)} ${n(h * 0.35)}A${n(h * 0.62)} ${n(h * 0.62)} 0 0 1 ${n(-h * 0.62)} ${n(h * 0.35)}C${n(-h * 0.62)} 0 ${n(-h * 0.3)} ${n(-h * 0.4)} 0 ${-h}Z`;

/* ------------------------------------------------- the things of the shop */

const LOGO = {
  blueArc: "M100 15A59 59 0 1 0 101 108A54 54 0 1 1 100 15Z",
  orangeArc: "M24.5 58A48.500 48.500 0 1 1 78.500 110.700A44.300 44.300 0 1 0 24.500 58Z",
  left: "M66.800 35.700L38.500 43.700Q34.500 45 34.500 49V77Q34.500 80.500 38.500 82L66.800 90.300Z",
  right: "M66.800 35.700L95 43.500Q99 45 99 49V77Q99 81 95 82.500L66.800 90.300Z",
  s: "M58 50C50 45 43 47 43 54C43 63 58 61 58 71C58 79 50 81 43.500 77",
  b: "M75.500 79V53C77 46 89 46 89 54Q89 61 79 62C94 63 94 78 82 77.500",
};
const logo = (x, y, scale) =>
  `<g transform="translate(${n(x - 62.5 * scale)} ${n(y - 62.5 * scale)})scale(${scale})" stroke="none" opacity="LOGO"><circle cx="63" cy="62" r="62" fill="PAPER"/><path d="${LOGO.blueArc}${LOGO.left}" fill="BLUE"/><path d="${LOGO.orangeArc}${LOGO.right}" fill="ORANGE"/><g fill="none" stroke-width="7"><path d="${LOGO.s}" stroke="ORANGE"/><path d="${LOGO.b}" stroke="BLUE"/></g></g>`;

const scallops = Array.from({ length: 7 }, (_, i) => {
  const x = 25 + i * 48;
  return `M${x} 852V862A24 24 0 0 0 ${x + 48} 862V852`;
}).join("");
const pot = (x, y) =>
  at(
    x,
    y,
    0,
    [-58, 58, -30, 30, 0]
      .map(
        (a) =>
          `<path d="M0 0C-15 -14 -13 -38 0 -54C13 -38 15 -14 0 0Z" transform="translate(0 -30)rotate(${a})"/>`,
      )
      .join("") +
      path("M-20 -34H20L15 0H-15Z") +
      box(-24, -40, 48, 11, 3),
  );
const leg = (x, slope, y) => n(x + (y - 550) * slope);
const rungs = [592, 632, 674, 716];

/** [the space it takes: x, y, width, height], and the drawing. */
const THINGS = [
  [
    [60, 50, 165, 130],
    at(
      142,
      116,
      -12,
      path("M-24 -40L-14 -60H30L40 -40Z") +
        box(-60, -50, 24, 12, 3) +
        box(-74, -42, 148, 90, 13) +
        circle(16, 4, 42) +
        circle(16, 4, 30) +
        line("M-2 4A18 18 0 0 1 12 -14") +
        box(-62, -28, 26, 14, 3) +
        box(54, -32, 11, 8, 2),
    ),
  ],
  [
    [402, 12, 234, 180],
    [-64, -42, -20, 2, 24, 46]
      .map((a) =>
        at(
          522,
          172,
          a,
          path("M-9 0L-29 -140Q0 -158 29 -140L9 0Z") + line("M-14 -40H14M-19 -76H19M-24 -110H24"),
        ),
      )
      .join("") +
      circle(522, 172, 18) +
      circle(522, 172, 7),
  ],
  [
    [176, 198, 380, 262],
    bar("M226 312V392M242 312V392", 12) +
      bar("M520 292V360", 14) +
      line("M252 332L330 326M252 354L330 347M252 378L334 370") +
      box(196, 390, 72, 14, 7) +
      circle(208, 410, 7) +
      circle(256, 410, 7) +
      box(492, 356, 52, 12, 6) +
      circle(502, 374, 6) +
      circle(535, 374, 6) +
      path(
        "M215 226L478 204Q522 200 541 222Q552 236 552 262V284Q552 298 538 300L272 318H200Q180 318 180 300V258Q182 230 215 226Z",
      ) +
      line(
        "M250 223Q272 236 272 262V317M464 205Q490 214 490 242V303M272 240L488 221M196 317V270Q198 254 210 254Q222 254 222 270V317",
      ) +
      path("M272 266L490 246V266L272 288Z") +
      line("M284 280L480 261") +
      box(504, 224, 28, 15, 3) +
      circle(511, 253, 4) +
      circle(527, 251, 4) +
      path(
        "M286 287C318 322 304 384 332 418C358 450 402 454 444 444L512 456C540 452 546 392 514 390C490 384 482 332 466 270Z",
      ) +
      line(
        "M328 283C372 328 332 372 368 416Q384 434 410 432M374 279C416 322 376 362 410 400Q428 416 452 412M420 275C458 314 424 346 452 382Q464 396 490 390",
      ) +
      oval(515, 423, 23, 33) +
      line("M516 406C502 408 502 438 516 440C530 438 526 420 516 422"),
  ],
  [
    [596, 112, 200, 236],
    path("M716 153L742 162L794 326L752 341L722 326ZM600 326L630 343L666 334L678 288H655Z") +
      path("M668 153H716L762 322L722 326L712 286H655L638 330L600 326Z") +
      path("M691 206L673 252H708Z") +
      [
        [679, 171],
        [703, 171],
        [671, 194],
        [709, 194],
        [662, 219],
        [716, 219],
        [651, 246],
        [724, 246],
        [641, 272],
        [733, 273],
        [673, 269],
        [700, 269],
        [628, 303],
        [740, 302],
      ]
        .map(([x, y]) => circle(x, y, 6.5))
        .join("") +
      rays(696, 236, 100, 122, -128, -22, 8),
  ],
  [
    [818, 130, 270, 246],
    bar("M878 316V366M1024 304V366", 16) +
      line("M860 370H896M1006 370H1042") +
      bar("M896 158V190M1004 144V176", 7) +
      path("M872 164Q880 146 920 152Q910 168 872 164ZM980 149Q988 131 1028 137Q1018 153 980 149Z") +
      path("M824 192L1068 158L1084 165V307L838 328L824 322Z") +
      path("M824 192L1068 158V300L824 322Z") +
      path("M836 202L1057 171V290L836 310Z") +
      path("M926 270A36 36 0 0 1 997 263") +
      rays(961, 264, 48, 74, -168, -18, 9) +
      line(
        "M836 274Q854 248 878 262Q902 246 922 268Q942 276 952 294M836 296Q890 270 952 294Q990 262 1020 274Q1034 250 1057 260",
      ),
  ],
  [
    [1096, 6, 150, 148],
    [0, 60, 120, 180, 240, 300]
      .map((a) => at(1172, 80, a, path("M0 0C18 -20 16 -48 -8 -70C-28 -48 -26 -20 0 0Z")))
      .join("") + circle(1172, 80, 7),
  ],
  [
    [754, 24, 124, 114],
    [
      [816, 62],
      [790, 100],
      [842, 100],
    ]
      .map(([x, y]) => `<circle cx="${x}" cy="${y}" r="34" fill="none"/>`)
      .join(""),
  ],
  [
    [58, 266, 104, 110],
    path("M86 303V288H134V303") +
      box(80, 270, 60, 20, 6) +
      line("M92 274V286M104 274V286M116 274V286M128 274V286") +
      path("M78 303H142Q157 306 157 320V356Q157 370 143 370H77Q63 370 63 356V320Q63 306 78 303Z") +
      line("M63 318H146V356H63") +
      at(108, 338, 0, path(drop(13))),
  ],
  [
    [50, 382, 126, 120],
    at(
      113,
      440,
      0,
      path(
        smooth(
          Array.from({ length: 32 }, (_, i) => {
            const r = 38 + 19 * Math.cos((i * Math.PI) / 2) + (i % 8 === 0 ? 5 : 0);
            const a = rad(i * 11.25);
            return [Math.cos(a) * r, Math.sin(a) * r];
          }),
          true,
        ),
      ),
    ),
  ],
  [
    [166, 436, 146, 64],
    at(
      239,
      468,
      -17,
      path("M-62 -12H44L72 0L44 12H-62Q-72 12 -72 0Q-72 -12 -62 -12Z") +
        line("M-50 -12V12M44 -12V12M-50 -4H44M-50 4H44M62 -4V4"),
    ),
  ],
  [
    [28, 498, 332, 194],
    path(
      "M86 538L268 503Q306 498 316 540Q318 592 358 624Q302 628 236 678Q192 698 162 686L140 610Z",
    ) +
      line("M158 640L314 588M196 592L248 530M212 604L288 520M230 608L264 568") +
      oval(86, 604, 54, 67) +
      oval(86, 604, 43, 54) +
      oval(86, 604, 32, 41) +
      oval(86, 604, 19, 25),
  ],
  [
    [440, 364, 308, 242],
    path(
      "M620 510C590 498 546 536 502 520C470 510 438 532 444 572Q448 602 466 602C492 572 522 574 552 590C604 584 652 590 694 536Z",
    ) +
      line("M482 548C520 544 546 566 586 552C612 540 632 552 652 536") +
      bar("M710 424L692 464L634 458Q608 458 610 490", 8) +
      at(721, 401, 28, box(-14, -38, 28, 76, 14)) +
      at(
        672,
        500,
        12,
        path("M-54 -24H50V24H-54Q-64 24 -64 0Q-64 -24 -54 -24Z") +
          oval(50, 0, 13, 24) +
          oval(50, 0, 5, 11),
      ),
  ],
  [
    [764, 478, 146, 142],
    path("M822 592C820 572 803 568 803 548A35 35 0 1 1 873 548C873 568 856 572 854 592Z") +
      line(
        "M832 590L827 562L833 568L838 562L843 568L849 562L844 590M822 601H854M825 609H851M831 616H845",
      ) +
      rays(838, 548, 50, 68, -200, 20, 9),
  ],
  [
    [908, 384, 196, 154],
    at(
      1007,
      461,
      -19,
      path("M-70 10H86L92 38H-76Z") +
        path("M-84 -4H78L84 12H-78Z") +
        box(-90, -46, 168, 44, 15) +
        line("M-88 -20H76") +
        circle(-68, -11, 5) +
        circle(56, -33, 5),
    ),
  ],
  [
    [344, 600, 104, 134],
    at(
      396,
      667,
      37,
      path("M-19 -46H19Q38 -8 0 64Q-38 -8 -19 -46Z") +
        box(-22, -80, 44, 34, 4) +
        line("M-22 -56H22M0 5V62") +
        circle(0, -3, 8),
    ),
  ],
  [
    [218, 692, 216, 92],
    line("M230 704L292 711M238 772Q246 716 292 711Q332 712 352 742Q378 770 422 752") +
      circle(230, 704, 8) +
      circle(423, 752, 8) +
      box(284, 703, 16, 16) +
      box(230, 764, 16, 16),
  ],
  [
    [478, 582, 302, 110],
    line('M480 642C516 594 560 640 604 641H660" stroke-dasharray="12 11') +
      [
        [-1, 607],
        [1, 667],
      ]
        .map(([k, y]) => at(746, y, 28 * k, oval(0, 0, 33, 21) + oval(1, 0, 22, 11)))
        .join("") +
      path("M610 604Q666 606 726 650L714 660Q650 642 610 604Z") +
      path("M608 670Q664 666 726 624L714 614Q650 632 608 670Z") +
      circle(690, 637, 6),
  ],
  [
    [478, 684, 164, 102],
    path("M484 722V752Q490 784 543 784Q562 784 578 778L600 740Z") +
      oval(542, 721, 58, 35) +
      oval(542, 720, 39, 21) +
      line("M508 730Q540 704 576 730") +
      path("M576 742Q604 754 638 730L632 774Q604 786 576 778Z"),
  ],
  [
    [744, 648, 162, 106],
    at(
      824,
      702,
      -27,
      path("M-42 -10L-88 16H-42Z") +
        line("M-58 -1V16M-72 7V16") +
        path("M-42 -16H66Q84 -16 84 0Q84 16 66 16H-46Z") +
        box(-14, -7, 60, 14, 3) +
        line("M0 -7V7M10 -7V7M20 -7V7M30 -7V7M-32 -16L-36 16"),
    ),
  ],
  [
    [838, 682, 176, 110],
    at(
      964,
      736,
      -8,
      path("M-44 20L-116 26V44L-44 42Z") +
        line("M-116 20V54M-100 25V34M-86 24V33M-72 23V32M-58 22V31") +
        path("M-46 44V-6Q-46 -48 -4 -48H4Q46 -48 46 -6V44Z") +
        circle(4, 0, 29) +
        circle(4, 0, 19),
    ),
  ],
  [
    [1036, 530, 212, 240],
    bar(`M1146 552L${leg(1146, -0.2, 736)} 736M1168 552L${leg(1168, 0.32, 744)} 744`, 12) +
      bar(
        rungs
          .map(
            (y) =>
              `M${leg(1122, -0.35, y)} ${y}L${leg(1146, -0.2, y - 6)} ${y - 6}M${leg(1140, 0.2, y)} ${y}L${leg(1168, 0.32, y - 6)} ${y - 6}`,
          )
          .join(""),
        9,
      ) +
      bar(`M1122 552L${leg(1122, -0.35, 752)} 752M1140 552L${leg(1140, 0.2, 760)} 760`, 14) +
      box(1106, 536, 80, 16, 6),
  ],
  [
    [972, 768, 120, 116],
    at(1032, 826, 12, path(star(58, 28), ' stroke-width="4"') + line("M12 36Q10 16 32 4")),
  ],
  [
    [20, 786, 344, 256],
    path("M52 870V1030H334V870Z") +
      line(
        "M88 876V1030M320 876V1030M88 922H320M106 896L98 910M134 896L128 910M160 896L158 910M190 896V910M222 896L224 910M250 896L256 910M278 896L288 910",
      ) +
      path("M160 922H172V1030H160ZM240 922H252V1030H240Z") +
      line(
        "M88 1006H160M172 996H240M252 1006H320M104 966L134 936M112 984L144 950M186 974L218 940M196 986L226 954M266 966L296 936M276 984L306 950",
      ) +
      path("M80 790H318L361 852H25Z") +
      path(scallops) +
      line(
        "M103 790L73 852M137 790L121 852M171 790L169 852M205 790L217 852M239 790L265 852M279 790L313 852",
      ) +
      pot(70, 1040) +
      pot(346, 1040),
  ],
  [
    [394, 828, 156, 180],
    bar("M406 852V954", 11) +
      circle(406, 843, 9) +
      line(
        "M418 884C414 846 446 842 452 860C454 878 434 880 436 866M450 856C478 860 488 882 516 872C540 862 552 874 542 884C534 890 526 880 534 876",
      ) +
      box(414, 886, 130, 9, 4) +
      line("M448 896V916M516 896V916") +
      circle(448, 908, 5) +
      circle(516, 908, 5) +
      box(424, 916, 118, 88, 17) +
      at(483, 962, 0, path(star(32, 14))),
  ],
  [
    [690, 858, 310, 146],
    line("M958 896H996M958 912H982M958 928H982M958 944H996") +
      path(
        "M694 978V950Q695 936 706 930L742 884Q758 864 786 864H900Q936 864 938 900L943 962Q943 982 930 983H700Q694 983 694 978Z",
      ) +
      path("M724 920Q738 890 762 880H786L772 920ZM790 920L805 880H838V920Z") +
      line("M696 966H942M824 932H836") +
      box(698, 940, 20, 15, 5) +
      box(730, 938, 30, 14, 5) +
      circle(795, 978, 26) +
      circle(795, 978, 12) +
      circle(910, 976, 25) +
      circle(910, 976, 11) +
      logo(887, 910, 0.52),
  ],
  [
    [838, 940, 334, 172],
    line(
      'M846 1108C838 1050 878 1010 920 1014C962 1020 960 1082 920 1096C886 1100 878 1064 906 1048C954 1026 980 1094 1040 1072" stroke-dasharray="12 11',
    ) +
      path("M1014 1008L1168 982L1102 1074L1064 1046L1044 1070L1042 1034Z") +
      line("M1168 982L1042 1034M1168 982L1064 1046") +
      rays(1108, 1010, 48, 72, -132, -58, 4),
  ],
  [
    [460, 1012, 178, 180],
    bar("M506 1030L472 1170M590 1026L606 1100", 10) +
      line("M487 1136L528 1130") +
      path("M500 1026L596 1018L636 1172L620 1175L612 1144L542 1154L545 1184L528 1187Z") +
      path("M516 1042L584 1036L606 1130L532 1142Z") +
      line("M548 1112A19 19 0 0 1 586 1108") +
      rays(567, 1108, 28, 46, -165, -20, 6),
  ],
  [
    [910, 1122, 280, 106],
    at(
      1050,
      1176,
      -14,
      box(-136, -24, 272, 48, 7) +
        circle(-118, 8, 7) +
        line(
          Array.from({ length: 11 }, (_, i) => `M${-96 + i * 21} -24v${i % 2 ? 11 : 18}`).join(""),
        ),
    ),
  ],
];

/* --------------------------------------------- ribbons, leaves and dots */

/** Points on each ribbon's middle: x, y, and half its width. A sign that changes twists it. */
const RIBBONS = [
  [
    [950, 1004, 8],
    [1030, 930, 26],
    [1120, 896, 8],
    [1200, 950, -24],
    [1290, 1062, -20],
    [1330, 1090, 6],
    [1410, 1078, 26],
    [1500, 1112, 6],
    [1554, 1196, -26],
    [1650, 1216, -28],
    [1706, 1290, -12],
  ],
  [
    [506, 858, 5],
    [570, 826, 22],
    [640, 872, -5],
    [720, 850, -22],
    [796, 822, 14],
    [852, 842, 5],
  ],
  [
    [640, 1102, 14],
    [726, 1032, 24],
    [800, 1080, -5],
    [856, 1146, -24],
    [950, 1130, 12],
    [1046, 1104, 14],
  ],
  [
    [868, -44, 14],
    [908, 40, 26],
    [980, 78, 5],
    [1050, 96, -22],
    [1078, 150, -10],
  ],
  [
    [1100, 282, 20],
    [1174, 236, 24],
    [1254, 270, 20],
    [1316, 256, -6],
    [1376, 204, -24],
    [1444, 240, -14],
  ],
  [
    [1106, 444, 5],
    [1180, 400, 20],
    [1254, 424, -6],
    [1306, 412, -14],
  ],
  [
    [734, 438, 8],
    [800, 456, 20],
    [872, 424, 10],
    [946, 404, 4],
  ],
  [
    [552, 404, 8],
    [622, 372, 20],
    [694, 398, 10],
  ],
  [
    [864, 636, 5],
    [940, 602, -8],
    [1004, 552, 20],
    [1090, 566, 10],
  ],
  [
    [1072, 792, 6],
    [1150, 782, 20],
    [1224, 800, -14],
    [1296, 780, -6],
  ],
  [
    [262, 786, 5],
    [328, 780, 15],
    [390, 836, 8],
  ],
  [
    [84, 48, 6],
    [170, 18, 20],
    [250, 48, -8],
    [330, 30, -18],
    [384, 44, -6],
  ],
  [
    [1052, 1262, 12],
    [1124, 1216, 24],
    [1196, 1250, -8],
    [1262, 1250, -10],
  ],
];
const taken = [];
const wrap = (d) => Math.abs(((((d + SIZE / 2) % SIZE) + SIZE) % SIZE) - SIZE / 2);
const ribbons = RIBBONS.map((points) => {
  const get = (i) => points[Math.max(0, Math.min(points.length - 1, i))];
  const mid = [];
  for (let i = 0; i < points.length - 1; i++)
    for (let k = 0; k < 6; k++) {
      const t = k / 6;
      mid.push(
        [0, 1, 2].map((j) => {
          const [a, b, c, e] = [get(i - 1)[j], get(i)[j], get(i + 1)[j], get(i + 2)[j]];
          return (
            0.5 *
            (2 * b +
              (c - a) * t +
              (2 * a - 5 * b + 4 * c - e) * t * t +
              (3 * b - a - 3 * c + e) * t ** 3)
          );
        }),
      );
    }
  mid.push(points.at(-1));
  for (const [x, y, w] of mid) taken.push([x, y, Math.abs(w) + 6]);
  return [-1, -0.5, 0, 0.5, 1]
    .map((k) => {
      const strand = mid.map(([x, y, w], i) => {
        const [p, q] = [mid[Math.max(0, i - 1)], mid[Math.min(mid.length - 1, i + 1)]];
        const [dx, dy] = [q[0] - p[0], q[1] - p[1]];
        const l = Math.hypot(dx, dy) || 1;
        return [x - (dy / l) * w * k, y + (dx / l) * w * k];
      });
      return line(smooth(strand.filter((_, i) => i % 2 === 0 || i === strand.length - 1)));
    })
    .join("");
}).join("\n");

const petal = (l, w) =>
  path(
    `M0 0C${n(-w)} ${n(-l * 0.45)} ${n(-w)} ${n(-l)} 0 ${n(-l)}C${n(w)} ${n(-l)} ${n(w)} ${n(-l * 0.45)} 0 0Z`,
  );
const SMALL = [
  // [radius it needs, how many at most, the drawing]
  [
    46,
    14,
    () =>
      [-72, -38, 0, 38, 72]
        .map(
          (a, i) =>
            `<g transform="rotate(${a})translate(0 -10)">${petal(i === 2 ? 50 : i % 4 ? 42 : 32, 11)}</g>`,
        )
        .join(""),
  ],
  [
    34,
    14,
    () => {
      const out = [];
      for (let x = -30; x <= 30; x += 11)
        for (let y = -22; y <= 22; y += 11) {
          const q = x + (Math.abs(y / 11) % 2 ? 5.5 : 0);
          if ((q / 32) ** 2 + (y / 24) ** 2 <= 1) out.push(`M${n(q)} ${y}h.1`);
        }
      return `<path d="${out.join("")}" stroke-width="5.5"/>`;
    },
  ],
  [30, 6, () => `<circle r="19" fill="none"/>` + line("M0 -29V29M-29 0H29")],
  [
    27,
    16,
    () =>
      [-34, 0, 34]
        .map((a) => `<g transform="translate(0 20)rotate(${a})">${petal(38, 9)}</g>`)
        .join(""),
  ],
  [23, 14, () => path("M0 -22Q3 -3 20 0Q3 3 0 22Q-3 3 -20 0Q-3 -3 0 -22Z")],
  [19, 12, () => path(drop(18))],
  [14, 46, () => petal(26, 9).replace("<path", '<path transform="translate(0 13)"')],
  [8, 50, () => `<circle r="4.6"/>`],
];
const small = [];
for (const [r, most, draw] of SMALL) {
  let left = most;
  for (let tries = 0; tries < 6000 && left; tries++) {
    const [x, y] = [between(0, SIZE), between(0, SIZE)];
    const clash =
      THINGS.some(
        ([[bx, by, w, h]]) =>
          wrap(x - bx - w / 2) < w / 2 + r + 3 && wrap(y - by - h / 2) < h / 2 + r + 3,
      ) || taken.some(([tx, ty, tr]) => Math.hypot(wrap(x - tx), wrap(y - ty)) < tr + r);
    if (clash) continue;
    left--;
    taken.push([x, y, r]);
    const upright = r === 23 || r === 30;
    small.push(
      at(x, y, upright ? between(-14, 14) : r === 19 ? between(-20, 20) : between(-50, 50), draw()),
    );
  }
}

/* ----------------------------------------------------------- the picture */

// Each layer is drawn once and shown nine times, one square off on every side.
const around = (id) =>
  [-SIZE, 0, SIZE]
    .flatMap((x) => [-SIZE, 0, SIZE].map((y) => `<use href="#${id}" x="${x}" y="${y}"/>`))
    .join("");
// Things stand on a halo of paper, so a ribbon passes behind them without touching: the same shapes
// once more underneath, all in paper, with wide edges.
const halo = THINGS.map(([, d]) =>
  d
    .replace(/<g transform="[^"]*" stroke="none" opacity="LOGO">.*?<\/g><\/g>/g, "")
    .replace(/ stroke="PAPER" stroke-width="[^"]*"/g, "")
    .replace(/ stroke-width="([^"]*)"/g, (_, w) => ` stroke-width="${Number(w) + 16}"`)
    .replace(/ stroke-dasharray="[^"]*"/g, ""),
).join("\n");
mkdirSync(fileURLToPath(new URL("../src/assets/", import.meta.url)), { recursive: true });
for (const [name, c] of Object.entries(THEMES)) {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">
<defs>
<g id="ribbons" stroke-width="2.8">
${ribbons}
</g>
<g id="small">
${small.join("\n")}
</g>
<g id="things">
${THINGS.map(([, d]) => `<g>${d}</g>`).join("\n")}
</g>
<g id="halo">
${halo}
</g>
</defs>
<rect width="${SIZE}" height="${SIZE}" fill="PAPER"/>
<g fill="PAPER" stroke="INK" stroke-width="3.8" stroke-linecap="round" stroke-linejoin="round">
${around("ribbons")}
${around("small")}
<g stroke="PAPER" stroke-width="20">${around("halo")}</g>
${around("things")}
</g>
</svg>
`
      .replace(/(\.\d*?[1-9])0+(?=\D)/g, "$1")
      .replaceAll("PAPER", c.paper)
      .replaceAll("INK", c.ink)
      .replaceAll("BLUE", c.blue)
      .replaceAll("ORANGE", c.orange)
      .replaceAll('"LOGO"', `"${c.logo}"`);
  const file = fileURLToPath(new URL(`../src/assets/chat-wallpaper-${name}.svg`, import.meta.url));
  writeFileSync(file, svg);
  console.log(`${file}: ${Math.round(svg.length / 1024)} KB`);
}
