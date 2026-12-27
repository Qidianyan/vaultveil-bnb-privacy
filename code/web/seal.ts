// Guilloché engraving, drawn at device scale.
export function engrave(page: number) {
  const canvas = document.querySelector("canvas")!,
    g = canvas.getContext("2d")!;
  canvas.width = 1280;
  canvas.height = 650;
  g.translate(647, 325);
  const tau = Math.PI * 2;
  function line(points: number[][], opacity: number, w = 1) {
    g.strokeStyle = "rgba(200,176,123," + opacity + ")";
    g.lineWidth = w;
    g.beginPath();
    points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.stroke();
  }
  function polar(t: number, r: number) {
    return [Math.cos(t) * r, Math.sin(t) * r];
  }
  function ring(fn: (t: number) => number, alpha: number, w = 1) {
    line(
      Array.from({ length: 901 }, (_, i) =>
        polar((tau * i) / 900, fn((tau * i) / 900)),
      ),
      alpha,
      w,
    );
  }
  for (let i = 0; i < 52; i++) {
    const d = i / 51;
    line(
      Array.from({ length: 651 }, (_, j) => {
        const x = j * 2 - 650;
        return [
          x,
          (d - 0.5) * 150 +
            Math.sin(x * 0.006 + d * 2.6) * 72 +
            (d - 0.5) * 125 * Math.cos(x * 0.01),
        ];
      }),
      0.15,
    );
  }
  g.fillStyle = "#0B0D10";
  g.beginPath();
  g.arc(0, 0, 257, 0, tau);
  g.fill();
  for (const radius of [96, 105, 115, 241, 249, 257, 284, 302])
    ring(() => radius, 0.6, 1.35);
  for (let i = 0; i < 144; i++) {
    const a = (tau * i) / 144;
    line([polar(a, 260), polar(a, i % 6 ? 267 : 281)], 0.7, i % 6 ? 1 : 2);
  }
  for (let i = 0; i < 72; i++) {
    const d = i / 72;
    ring(
      (t) =>
        177 +
        32 * Math.cos((11 + page) * t + tau * d) +
        26 * Math.cos((11 + page) * t - tau * d * 0.5) +
        4 * Math.sin(t * 36),
      0.54,
      1.15,
    );
  }
  for (let i = 0; i < 32; i++)
    line([polar((i * tau) / 32, 99), polar((i * tau) / 32, 102)], 0.8, 2);
  for (const s of [-1, 1])
    for (let i = 0; i < 6; i++)
      line(
        [
          [s * (62 - i * 5), -41],
          [0, 67 - i * 9],
        ],
        0.94,
        2.4,
      );
  line(
    [
      [-24, -42],
      [24, -42],
      [0, 2],
      [-24, -42],
    ],
    1,
    2,
  );
  for (let i = 0; i < 4; i++) {
    const [x, y] = polar((tau * i) / 4, 302);
    g.fillStyle = "#C8B07B";
    g.fillRect(x - 4, y - 4, 8, 8);
  }
}
