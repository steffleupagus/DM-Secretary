///
/// Draws pie charts as a PNG. The two packages it draws with are only loaded when a chart is made, so the bot starts without them
///

/// The colours of the slices, biggest first. The order keeps neighbours apart, also for people who are colour-blind
const COLORS = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"];
const OTHER  = { NAME:"other/unknown", COLOR:"#a6a6a6" };
const INK    = { BACKGROUND:"#ffffff", TITLE:"#191919", TEXT:"#666666" };

/// Sizes in pixels. PIE.WIDTH is the space for one pie with its labels, and TABLE is the list under the pies
const PIE    = { WIDTH:620, RADIUS:170, TOP:130, LABEL_GAP:16, MIN_LABELED:0.05 };
const TABLE  = { ROW:34, NAME:200, COLUMN:150, SWATCH:18, MARGIN:40 };
const FONT   = "DejaVu Sans";

/// Load the drawing package and the font. The font comes from a package, because the server may not have any
function loadCanvas()
{
	const { createCanvas, GlobalFonts } = require("@napi-rs/canvas");
	if (!GlobalFonts.has(FONT)) GlobalFonts.registerFromPath(require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans.ttf"), FONT);
	return createCanvas;
}

///
/// Choose the slices: the most common names get a colour, and everything else goes into OTHER. All pies share them, so a name has
/// the same colour in each
/// @pies: { title: { name: count } }
/// → [{ name, color, counts }], with a count for each pie
///
function chooseSlices(pies)
{
	const counts = Object.values(pies);
	const countsOf = (name) => counts.map(pie => pie[name] || 0);
	const sum = (numbers) => numbers.reduce((a, b) => a + b, 0);

	const names = [...new Set(counts.flatMap(Object.keys))].filter(name => name != OTHER.NAME)
		.sort((a, b) => sum(countsOf(b)) - sum(countsOf(a)));
	const slices = names.slice(0, COLORS.length).map((name, i) => ({ name, color: COLORS[i], counts: countsOf(name) }));

	//What has no slice of its own
	const rest = [OTHER.NAME, ...names.slice(COLORS.length)].map(countsOf);
	const other = counts.map((_, i) => sum(rest.map(row => row[i])));
	if (sum(other)) slices.push({ name: OTHER.NAME, color: OTHER.COLOR, counts: other });
	return slices;
}

///
/// Draw one or more pies next to each other, with a list of the numbers under them
/// @title: What is written at the top
/// @pies: { title: { name: count } }. Pies without counts are left out
/// Returns: the PNG as a Buffer, or null if there is nothing to draw
///
function drawPies(title, pies)
{
	pies = Object.fromEntries(Object.entries(pies).filter(([, counts]) => Object.values(counts).some(count => count > 0)));
	const titles = Object.keys(pies);
	if (titles.length == 0) return null;

	const slices = chooseSlices(pies);
	const totals = titles.map((_, i) => slices.reduce((total, slice) => total + slice.counts[i], 0));
	const tableTop = PIE.TOP + 2 * PIE.RADIUS + 70;
	const width = PIE.WIDTH * titles.length;
	const canvas = loadCanvas()(width, tableTop + TABLE.ROW * slices.length + TABLE.MARGIN);
	const ctx = canvas.getContext("2d");
	const write = (text, x, y, size, color, align) =>
	{
		ctx.font = `${size}px "${FONT}"`;
		ctx.fillStyle = color;
		ctx.textAlign = align;
		ctx.fillText(text, x, y);
	}

	ctx.fillStyle = INK.BACKGROUND;
	ctx.fillRect(0, 0, canvas.width, canvas.height);
	ctx.textBaseline = "middle";
	write(title, width / 2, 36, 30, INK.TITLE, "center");

	titles.forEach((name, i) =>
	{
		const x = PIE.WIDTH * (i + 0.5), y = PIE.TOP + PIE.RADIUS;
		write(name, x, 84, 22, INK.TEXT, "center");

		//The slices clockwise from the top, with a white line between them
		let start = -Math.PI / 2;
		slices.filter(slice => slice.counts[i]).forEach(slice =>
		{
			const share = slice.counts[i] / totals[i], end = start + share * 2 * Math.PI, middle = (start + end) / 2;
			ctx.beginPath();
			ctx.moveTo(x, y);
			ctx.arc(x, y, PIE.RADIUS, start, end);
			ctx.closePath();
			ctx.fillStyle = slice.color;
			ctx.fill();
			ctx.strokeStyle = INK.BACKGROUND;
			ctx.lineWidth = 2;
			if (share < 1) ctx.stroke();

			//The name next to the slice, if the slice is big enough. The small ones are only in the list
			const distance = PIE.RADIUS + PIE.LABEL_GAP;
			if (share >= PIE.MIN_LABELED)
				write(slice.name, x + distance * Math.cos(middle), y + distance * Math.sin(middle), 16, INK.TITLE, Math.cos(middle) < 0 ? "right" : "left");
			start = end;
		})
	})

	//The list: a colour, the name, and the count and share in each pie
	const left = (width - TABLE.NAME - TABLE.COLUMN * titles.length) / 2;
	const column = (i) => left + TABLE.NAME + TABLE.COLUMN * (i + 1);
	titles.forEach((name, i) => write(name, column(i), tableTop - 24, 16, INK.TEXT, "right"));
	slices.forEach((slice, row) =>
	{
		const y = tableTop + TABLE.ROW * (row + 0.5);
		ctx.fillStyle = slice.color;
		ctx.fillRect(left, y - TABLE.SWATCH / 2, TABLE.SWATCH, TABLE.SWATCH);
		write(slice.name, left + TABLE.SWATCH + 12, y, 16, INK.TITLE, "left");
		slice.counts.forEach((count, i) => write(`${count} (${Math.round(100 * count / totals[i])}%)`, column(i), y, 16, INK.TITLE, "right"));
	})
	return canvas.toBuffer("image/png");
}

module.exports = {
	drawPies
}
