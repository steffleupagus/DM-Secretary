///
/// Draws a pie chart as a PNG, with a label for every slice. The two packages it draws with are only loaded when a chart is made, so the
/// bot starts without them
///

/// The colours of the slices. With more slices they are used again, first lighter and then darker. The labels say what a slice is, so the
/// colours only have to keep neighbours apart
const COLORS = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"];
const SHADES = [{ MIX:0, AMOUNT:0 }, { MIX:255, AMOUNT:0.5 }, { MIX:0, AMOUNT:0.4 }];
const OTHER  = { NAME:"other/unknown", COLOR:"#a6a6a6" };
const REST   = { COLOR:"#737373" };
const INK    = { BACKGROUND:"#ffffff", TITLE:"#191919", TEXT:"#666666", LINE:"#a6a6a6" };

/// Sizes in pixels. LABEL.GAP is from the pie to the labels, and LABEL.ROW is the least space from one label to the next
const PIE    = { WIDTH:1500, HEIGHT:1060, RADIUS:420, TOP:100, BOTTOM:40 };
const LABEL  = { GAP:70, ROW:24, SIZE:17 };
const FONT   = "DejaVu Sans";

/// Load the drawing package and the font. The font comes from a package, because the server may not have any
function loadCanvas()
{
	const { createCanvas, GlobalFonts } = require("@napi-rs/canvas");
	if (!GlobalFonts.has(FONT)) GlobalFonts.registerFromPath(require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans.ttf"), FONT);
	return createCanvas;
}

/// The colour of the slice at a position
function getColor(index)
{
	const { MIX, AMOUNT } = SHADES[Math.floor(index / COLORS.length) % SHADES.length];
	const parts = COLORS[index % COLORS.length].match(/[0-9a-f]{2}/g).map(part => parseInt(part, 16));
	return `rgb(${parts.map(part => Math.round(part + (MIX - part) * AMOUNT)).join(", ")})`;
}

///
/// Work out the slices, clockwise from the top: by name, then the ones over the limit as one slice (REST), and OTHER last
/// @counts: { name: count }
/// @limit: How many names get their own slice, the biggest first. OTHER doesn't count as one
/// → [{ name, count, share, start, end, middle, color }], with the angles in radians
///
function makeSlices(counts, limit = Infinity)
{
	const sum = (names) => names.reduce((total, name) => total + counts[name], 0);
	const names = Object.keys(counts).filter(name => counts[name] > 0 && name != OTHER.NAME).sort((a, b) => counts[b] - counts[a]);
	const rest = names.slice(limit);

	const parts = names.slice(0, limit).sort().map((name, i) => ({ name, count: counts[name], color: getColor(i) }));
	if (rest.length) parts.push({ name: `${rest.length} more`, count: sum(rest), color: REST.COLOR });
	if (counts[OTHER.NAME]) parts.push({ name: OTHER.NAME, count: counts[OTHER.NAME], color: OTHER.COLOR });

	//Where each slice is
	const total = parts.reduce((total, { count }) => total + count, 0);
	let start = -Math.PI / 2;
	return parts.map((part) =>
	{
		const share = part.count / total, end = start + share * 2 * Math.PI;
		const slice = { ...part, share, start, end, middle: (start + end) / 2 };
		start = end;
		return slice;
	});
}

///
/// Move labels apart so that none overlap, as close as possible to where they should be
/// @heights: Where each should be, from top to bottom
/// @top, @bottom: The space there is. It must be enough for all of them
/// Returns: where each goes
///
function spreadLabels(heights, top, bottom)
{
	//Push them down from the one above, and then up again from the bottom
	const spread = [];
	heights.forEach((height, i) => spread.push(Math.max(height, i ? spread[i - 1] + LABEL.ROW : top)));
	for (let i = spread.length - 1; i >= 0; i--)
		spread[i] = Math.min(spread[i], i == spread.length - 1 ? bottom : spread[i + 1] - LABEL.ROW);
	return spread;
}

///
/// Draw a pie with the name, count and share of every slice next to it
/// @title: What is written at the top
/// @counts, @limit: As for makeSlices
/// Returns: the PNG as a Buffer, or null if there is nothing to draw
///
function drawPie(title, counts, limit)
{
	const slices = makeSlices(counts, limit);
	if (slices.length == 0) return null;

	//The labels of each side, from top to bottom. The picture gets higher if they don't fit
	const sides = [1, -1].map(side => ({ side, slices: slices.filter(({ middle }) => (Math.cos(middle) >= 0) == (side == 1))
		.sort((a, b) => Math.sin(a.middle) - Math.sin(b.middle)) }));
	const height = Math.max(PIE.HEIGHT, PIE.TOP + PIE.BOTTOM + LABEL.ROW * Math.max(...sides.map(({ slices }) => slices.length)));
	const x = PIE.WIDTH / 2, y = (PIE.TOP + height - PIE.BOTTOM) / 2;

	const canvas = loadCanvas()(PIE.WIDTH, height);
	const ctx = canvas.getContext("2d");
	ctx.fillStyle = INK.BACKGROUND;
	ctx.fillRect(0, 0, PIE.WIDTH, height);
	ctx.textBaseline = "middle";
	ctx.textAlign = "center";
	ctx.font = `32px "${FONT}"`;
	ctx.fillStyle = INK.TITLE;
	ctx.fillText(title, x, 44);

	//The slices, with a white line between them
	slices.forEach(({ start, end, share, color }) =>
	{
		ctx.beginPath();
		ctx.moveTo(x, y);
		ctx.arc(x, y, PIE.RADIUS, start, end);
		ctx.closePath();
		ctx.fillStyle = color;
		ctx.fill();
		ctx.strokeStyle = INK.BACKGROUND;
		ctx.lineWidth = 2;
		if (share < 1) ctx.stroke();
	});

	//The labels, each with a line to its slice
	ctx.font = `${LABEL.SIZE}px "${FONT}"`;
	ctx.textAlign = "left";
	sides.forEach(({ side, slices }) =>
	{
		const heights = spreadLabels(slices.map(({ middle }) => y + (PIE.RADIUS + 20) * Math.sin(middle)), PIE.TOP, height - PIE.BOTTOM);
		slices.forEach(({ name, count, share, middle }, i) =>
		{
			const labelX = x + side * (PIE.RADIUS + LABEL.GAP), labelY = heights[i];
			ctx.beginPath();
			ctx.moveTo(x + PIE.RADIUS * Math.cos(middle), y + PIE.RADIUS * Math.sin(middle));
			ctx.lineTo(labelX - side * 20, labelY);
			ctx.lineTo(labelX - side * 6, labelY);
			ctx.strokeStyle = INK.LINE;
			ctx.lineWidth = 1;
			ctx.stroke();

			//The name, and then the numbers in grey. On the left side, the two end at the line
			const numbers = ` ${count} (${(100 * share).toFixed(1)}%)`;
			const nameWidth = ctx.measureText(name).width;
			const left = side == 1 ? labelX : labelX - nameWidth - ctx.measureText(numbers).width;
			ctx.fillStyle = INK.TITLE;
			ctx.fillText(name, left, labelY);
			ctx.fillStyle = INK.TEXT;
			ctx.fillText(numbers, left + nameWidth, labelY);
		});
	});
	return canvas.toBuffer("image/png");
}

module.exports = {
	makeSlices,
	spreadLabels,
	drawPie
}
