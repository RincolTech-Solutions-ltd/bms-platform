package com.rincoltech.bms.retail.evening.internal;

import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Compare;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Expense;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Report;
import com.rincoltech.bms.retail.evening.internal.EveningApi.RunningOut;
import com.rincoltech.bms.retail.evening.internal.EveningApi.ShopDay;
import java.awt.BasicStroke;
import java.awt.Color;
import java.awt.Font;
import java.awt.FontFormatException;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.font.FontRenderContext;
import java.awt.geom.Path2D;
import java.awt.geom.RoundRectangle2D;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.function.BiConsumer;
import javax.imageio.ImageIO;
import org.apache.pdfbox.cos.COSArray;
import org.apache.pdfbox.cos.COSName;
import org.apache.pdfbox.cos.COSString;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.pdmodel.PDPageContentStream;
import org.apache.pdfbox.pdmodel.common.PDRectangle;
import org.apache.pdfbox.pdmodel.graphics.image.LosslessFactory;
import org.apache.pdfbox.pdmodel.graphics.image.PDImageXObject;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/**
 * The evening report as pictures (issue #1144, ADR-170). Page one is the phone picture sent to WhatsApp: 1080 pixels wide
 * and never taller than {@link #MAX_HEIGHT} (WhatsApp shrinks a taller picture until it cannot be read), with the sales of
 * every shop as the one hero amount, the changes, the profit, the What to look at lines, a line per shop, and the first items about to
 * run out and buyers who owe; what does not fit is named as being in the PDF. The PDF is that page and then the detail
 * of every shop on as many pages as it takes. Drawn on the server with the app's own Open Sans files and colour tokens, so
 * the same report always gives the same pixels. The product rules hold (docs/ui-rules.md, product-ui-craft): a neutral
 * base, white cards with a hairline edge and no coloured stripe, one hero amount, four text sizes and one display size in
 * two weights, every amount right aligned in Open Sans's tabular figures and written {@code UGX 125,000} with the code
 * smaller, a change said in words with its arrow, never in colour alone.
 *
 * <p>Every string drawn is also listed ({@link #texts}), so a test proves the pictures show each figure of the report the
 * Evening report page shows. At most {@link #RENDERS} renders run at once: a picture of a large business holds a few
 * megabytes while it is drawn.
 */
@Component
class EveningPicture {

    static final int WIDTH = 1080;
    /** The tallest page: the phone picture and each PDF page. */
    static final int MAX_HEIGHT = 1600;
    /** Renders at once, across the job, the relay and the page. */
    static final int RENDERS = 2;

    private static final int MARGIN = 56;
    private static final int PAD = 44;
    private static final int GAP = 24;
    /** The space above the first block and below the last. */
    private static final int EDGE = 44;

    private static final int RADIUS = 28;
    private static final int INNER = WIDTH - 2 * MARGIN - 2 * PAD;
    /** The wrapped lines one What to look at line may take on the picture; a longer one ends in an ellipsis. */
    private static final int LINE_WRAP = 3;
    /** The rows of each list on page one. */
    private static final int SUMMARY_ROWS = 3;

    // The app's colour tokens (frontend/src/app/theme.css): background, surface, border, text, muted text, the neutral
    // tint.
    static final Color BG = new Color(0xF5F7F9);
    static final Color SURFACE = Color.WHITE;
    static final Color BORDER = new Color(0xE5E5E5);
    static final Color INK = new Color(0x1D2939);
    static final Color MUTED = new Color(0x5C6370);
    static final Color TINT = new Color(0xEEF1F4);
    /** The one brand colour (the Rincol default of --brand), only on the shop share bars. */
    static final Color BRAND = new Color(0x0077B6);

    private static final Font REGULAR = font("Regular");
    private static final Font SEMIBOLD = font("SemiBold");

    /** The display size, for the one hero amount. */
    static final Font DISPLAY = SEMIBOLD.deriveFont(104f);
    /** Titles, shop names and the money code beside the hero. */
    static final Font LARGE = SEMIBOLD.deriveFont(46f);

    static final Font BODY = REGULAR.deriveFont(34f);
    static final Font BODY_STRONG = SEMIBOLD.deriveFont(34f);
    static final Font SMALL = REGULAR.deriveFont(28f);

    private static final FontRenderContext FRC = new FontRenderContext(null, true, true);
    private static final DateTimeFormatter TIME = DateTimeFormatter.ofPattern("HH:mm", Locale.ENGLISH);

    private final Semaphore renders = new Semaphore(RENDERS, true);

    record Picture(byte[] png, byte[] pdf) {}

    /** The phone picture and the PDF, drawn once. */
    Picture render(Report report) {
        return limited(() -> {
            BufferedImage summary = page(summary(report));
            byte[] png = png(summary);
            List<BufferedImage> pages = new ArrayList<>();
            pages.add(summary);
            detailPages(report).forEach(blocks -> pages.add(page(blocks)));
            return new Picture(png, pdf(pages, png));
        });
    }

    /** Only the phone picture. */
    byte[] png(Report report) {
        return limited(() -> png(page(summary(report))));
    }

    /** Only the PDF: the phone picture and the detail pages. */
    byte[] pdf(Report report) {
        return render(report).pdf();
    }

    /** Every string the phone picture draws, in order. */
    List<String> summaryTexts(Report report) {
        Canvas measure = new Canvas(null);
        paint(summary(report), measure);
        return List.copyOf(measure.texts);
    }

    /** Every string the picture and the PDF draw, in order. */
    List<String> texts(Report report) {
        Canvas measure = new Canvas(null);
        paint(summary(report), measure);
        detailPages(report).forEach(blocks -> paint(blocks, measure));
        return List.copyOf(measure.texts);
    }

    /** The height of the phone picture, without drawing it. */
    int summaryHeight(Report report) {
        return height(summary(report));
    }

    /** The pages of the PDF after the phone picture. */
    int detailPageCount(Report report) {
        return detailPages(report).size();
    }

    BufferedImage image(Report report) {
        return page(summary(report));
    }

    private <T> T limited(java.util.function.Supplier<T> work) {
        try {
            if (!renders.tryAcquire(30, TimeUnit.SECONDS)) {
                throw new ApiException(
                        HttpStatus.SERVICE_UNAVAILABLE,
                        "evening_report_busy",
                        "The evening report is being drawn",
                        "Try again in a minute.");
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("interrupted while waiting to draw the evening report", e);
        }
        try {
            return work.get();
        } finally {
            renders.release();
        }
    }

    // ------------------------------------------------------------------------------------------------- pages

    /** A part of a page: its height, worked out before drawing, and how to draw it with its top at a given y. */
    private record Block(int height, BiConsumer<Canvas, Integer> paint) {}

    private static int height(List<Block> blocks) {
        int h = EDGE;
        for (Block b : blocks) {
            h += b.height() + GAP;
        }
        return h - GAP + EDGE;
    }

    private static void paint(List<Block> blocks, Canvas c) {
        int y = EDGE;
        for (Block b : blocks) {
            b.paint().accept(c, y);
            y += b.height() + GAP;
        }
    }

    private static BufferedImage page(List<Block> blocks) {
        int height = height(blocks);
        BufferedImage image = new BufferedImage(WIDTH, height, BufferedImage.TYPE_INT_RGB);
        Graphics2D g = image.createGraphics();
        try {
            hints(g);
            g.setColor(BG);
            g.fillRect(0, 0, WIDTH, height);
            paint(blocks, new Canvas(g));
        } finally {
            g.dispose();
        }
        return image;
    }

    /** Blocks laid on pages no taller than {@link #MAX_HEIGHT}; a block taller than a page has a page of its own. */
    private static List<List<Block>> paginate(List<Block> blocks) {
        List<List<Block>> pages = new ArrayList<>();
        List<Block> page = new ArrayList<>();
        for (Block b : blocks) {
            List<Block> with = new ArrayList<>(page);
            with.add(b);
            if (!page.isEmpty() && height(with) > MAX_HEIGHT) {
                pages.add(page);
                page = new ArrayList<>();
            }
            page.add(b);
        }
        if (!page.isEmpty()) {
            pages.add(page);
        }
        return pages;
    }

    // ------------------------------------------------------------------------------------------------- page one

    /**
     * The phone picture: the header, the hero, the What to look at lines and the footer always; then, while there is room under
     * {@link #MAX_HEIGHT}, a line per shop, the items about to run out and the buyers who owe most, each list cut to what
     * fits with the rest named as being in the PDF.
     */
    static List<Block> summary(Report r) {
        String cur = r.currency();
        List<Block> fixed = new ArrayList<>();
        fixed.add(header(r, "Evening report"));
        fixed.add(hero(r));
        if (!r.aiLines().isEmpty()) {
            fixed.add(toLookAt(r.aiLines()));
        }
        boolean several = r.shops().size() > 1;
        Block footer = footer(
                several || !r.runningOut().isEmpty() || !r.owing().isEmpty()
                        ? "Each shop in detail, every item and every buyer are in the PDF."
                        : "Made by BMS from the shop records. Open Evening report in the app for any day.");
        List<Section> sections = new ArrayList<>();
        if (several) {
            sections.add(new Section(
                    "Shops",
                    r.shops().stream()
                            .map(s -> new String[] {shopSummary(s), EveningText.money(cur, s.salesMinor())})
                            .toList()));
        }
        if (!r.runningOut().isEmpty()) {
            sections.add(new Section(
                    "About to run out",
                    r.runningOut().stream()
                            .limit(SUMMARY_ROWS)
                            .map(o -> new String[] {o.name() + " at " + o.shop(), daysLeft(o)})
                            .toList()));
        }
        if (!r.owing().isEmpty()) {
            sections.add(new Section(
                    "Who owes you most",
                    r.owing().stream()
                            .limit(SUMMARY_ROWS)
                            .map(o -> new String[] {o.name(), EveningText.money(cur, o.owedMinor())})
                            .toList()));
        }
        List<Block> blocks = new ArrayList<>(fixed);
        Block lists = fitSections(fixed, footer, sections);
        if (lists != null) {
            blocks.add(lists);
        }
        blocks.add(footer);
        return blocks;
    }

    /** A titled part of page one's list card and its rows: a name and an amount or a few words. */
    private record Section(String title, List<String[]> rows) {}

    /**
     * The list card of page one: every section starts with one row; sections are dropped from the last while even that does
     * not fit under {@link #MAX_HEIGHT}; then rows are added one section at a time, in turn, while they fit.
     */
    private static Block fitSections(List<Block> fixed, Block footer, List<Section> sections) {
        List<Section> kept = new ArrayList<>(sections);
        int[] rows = new int[kept.size()];
        java.util.Arrays.fill(rows, 1);
        // A business of two or three shops sees each of them when it fits: the shops come first.
        if (!kept.isEmpty() && "Shops".equals(kept.getFirst().title())) {
            rows[0] = Math.min(kept.getFirst().rows().size(), 3);
            while (rows[0] > 1 && !fits(fixed, footer, sectionsCard(kept, rows))) {
                rows[0]--;
            }
        }
        while (!kept.isEmpty() && !fits(fixed, footer, sectionsCard(kept, rows))) {
            kept.removeLast();
            rows = java.util.Arrays.copyOf(rows, kept.size());
        }
        if (kept.isEmpty()) {
            return null;
        }
        boolean grew = true;
        while (grew) {
            grew = false;
            for (int i = 0; i < kept.size(); i++) {
                if (rows[i] >= kept.get(i).rows().size()) {
                    continue;
                }
                rows[i]++;
                if (fits(fixed, footer, sectionsCard(kept, rows))) {
                    grew = true;
                } else {
                    rows[i]--;
                }
            }
        }
        return sectionsCard(kept, rows);
    }

    private static boolean fits(List<Block> fixed, Block footer, Block card) {
        List<Block> with = new ArrayList<>(fixed);
        with.add(card);
        with.add(footer);
        return height(with) <= MAX_HEIGHT;
    }

    private static Block sectionsCard(List<Section> sections, int[] rows) {
        int h = PAD + PAD - 8 + (sections.size() - 1) * 8;
        for (int i = 0; i < sections.size(); i++) {
            h += 48 + rows[i] * 46;
        }
        int[] shown = rows.clone();
        int height = h;
        return new Block(height, (c, top) -> {
            c.card(top, height, SURFACE, true);
            int x = MARGIN + PAD;
            int y = top + PAD;
            for (int i = 0; i < sections.size(); i++) {
                y = c.line(sections.get(i).title(), BODY_STRONG, INK, x, y, 48);
                for (String[] row : sections.get(i).rows().subList(0, shown[i])) {
                    y = c.row(row[0], row[1], BODY, BODY_STRONG, INK, x, y, 46);
                }
                y += 8;
            }
        });
    }

    private static String shopSummary(ShopDay s) {
        String change = EveningText.change(s.salesMinor(), s.yesterday().salesMinor());
        return change == null ? s.name() : s.name() + ", " + change;
    }

    private static String daysLeft(RunningOut o) {
        return o.daysLeft() < 1 ? "Out now" : EveningText.plural(o.daysLeft(), "day", "days") + " left";
    }

    private static Block header(Report r, String title) {
        int h = 40 + 62;
        return new Block(h, (c, top) -> {
            int y = c.line(
                    r.businessName() + ", " + EveningText.longDate(r.businessDate()), SMALL, MUTED, MARGIN, top, 40);
            c.line(title, LARGE, INK, MARGIN, y, 62);
        });
    }

    /** The shops the sales are of, as the page says it (issue #1401); a copy stored before that names what it holds. */
    static String salesOf(Report r) {
        if (r.shops().size() == 1) {
            return "Sales at " + r.total().name();
        }
        if (r.covers() == null) {
            return "Sales, " + r.shops().size() + " shops";
        }
        String shops = r.covers().shopWords();
        return "Sales, " + (r.covers().every() ? shops.replaceFirst("^All", "all") : shops);
    }

    /** Sales of every shop as the hero, the count, both comparisons and the profit. */
    private static Block hero(Report r) {
        String cur = r.currency();
        ShopDay t = r.total();
        int h = PAD + 40 + 124 + 50 + 50 + 4 + 66 + PAD;
        return new Block(h, (c, top) -> {
            c.card(top, h, SURFACE, true);
            int x = MARGIN + PAD;
            int y = top + PAD;
            y = c.row(salesOf(r), EveningText.plural(t.saleCount(), "sale", "sales"), SMALL, SMALL, MUTED, x, y, 40);
            y = c.hero(cur, t.salesMinor(), x, y);
            y = compareLine(c, cur, t.salesMinor(), t.yesterday(), false, x, y);
            y = compareLine(c, cur, t.salesMinor(), t.lastWeek(), true, x, y) + 4;
            c.row("Profit", EveningText.money(cur, t.profitMinor()), LARGE, LARGE, INK, x, y, 66);
        });
    }

    /** What to look at: {@link EveningLines} on the neutral tint, each at most {@link #LINE_WRAP} lines. */
    private static Block toLookAt(List<String> lines) {
        List<List<String>> wrapped = lines.stream()
                .map(l -> capped(wrap(l, BODY, INNER - 36), LINE_WRAP))
                .toList();
        int h = PAD
                + 56
                + 6
                + wrapped.stream().mapToInt(w -> w.size() * 48 + 10).sum()
                + PAD;
        return new Block(h, (c, top) -> {
            c.card(top, h, TINT, false);
            int x = MARGIN + PAD;
            int y = top + PAD;
            y = c.line("What to look at", BODY_STRONG, INK, x, y, 56) + 6;
            for (List<String> parts : wrapped) {
                c.dot(x + 8, y + 26);
                for (String part : parts) {
                    y = c.line(part, BODY, INK, x + 36, y, 48);
                }
                y += 10;
            }
        });
    }

    /** The first {@code max} lines, the last ending in an ellipsis when some were left out. */
    private static List<String> capped(List<String> lines, int max) {
        if (lines.size() <= max) {
            return lines;
        }
        List<String> out = new ArrayList<>(lines.subList(0, max));
        String rest = String.join(" ", lines.subList(max - 1, lines.size()));
        out.set(max - 1, fit(rest, BODY, INNER - 36));
        return out;
    }

    private static Block footer(String text) {
        List<String> parts = wrap(text, SMALL, WIDTH - 2 * MARGIN);
        int h = parts.size() * 40;
        return new Block(h, (c, top) -> {
            int y = top;
            for (String part : parts) {
                y = c.line(part, SMALL, MUTED, MARGIN, y, 40);
            }
        });
    }

    // ------------------------------------------------------------------------------------------------- the detail

    /** The PDF's pages after page one: how it was paid, each shop, and every list in full. */
    static List<List<Block>> detailPages(Report r) {
        String cur = r.currency();
        ZoneId zone = zone(r.timezone());
        List<Block> blocks = new ArrayList<>();
        blocks.add(header(r, "Each shop in detail"));
        blocks.add(paid(r));
        if (r.shops().size() > 1) {
            for (ShopDay s : r.shops()) {
                blocks.add(shopCard(s, cur));
            }
        } else if (r.shops().size() == 1) {
            ShopDay s = r.shops().getFirst();
            int h = cashHeight(s) + PAD * 2 + 62;
            blocks.add(new Block(h, (c, top) -> {
                c.card(top, h, SURFACE, true);
                int x = MARGIN + PAD;
                int y = c.line("Cash", LARGE, INK, x, top + PAD, 62);
                cashLines(c, s, cur, x, y);
            }));
        }
        if (!r.topItems().isEmpty()) {
            blocks.add(list(
                    "Top items",
                    r.topItems().stream()
                            .map(i -> new String[] {
                                i.name(),
                                EveningText.money(cur, i.salesMinor()),
                                "Sold " + (i.quantity() + " " + nz(i.unit())).strip()
                            })
                            .toList(),
                    null));
        }
        if (!r.runningOut().isEmpty()) {
            blocks.add(list(
                    "About to run out",
                    r.runningOut().stream()
                            .map(o -> new String[] {
                                o.name(),
                                o.daysLeft() < 1
                                        ? "Out now"
                                        : "About " + EveningText.plural(o.daysLeft(), "day", "days"),
                                (o.left() + " " + nz(o.unit())).strip() + " left at " + o.shop()
                            })
                            .toList(),
                    null));
        }
        if (!r.owing().isEmpty()) {
            blocks.add(list(
                    "Who owes you most",
                    r.owing().stream()
                            .map(o -> new String[] {
                                o.name(),
                                EveningText.money(cur, o.owedMinor()),
                                o.overdueMinor() <= 0
                                        ? "Not due yet"
                                        : EveningText.money(cur, o.overdueMinor()) + " past due"
                                                + (o.oldestDays() == null
                                                        ? ""
                                                        : ", " + EveningText.plural(o.oldestDays(), "day", "days")
                                                                + " late")
                            })
                            .toList(),
                    null));
        }
        blocks.add(list(
                "Sales by person",
                r.sellers().stream()
                        .map(s -> new String[] {
                            s.name(),
                            EveningText.money(cur, s.salesMinor()),
                            EveningText.plural(s.saleCount(), "sale", "sales")
                        })
                        .toList(),
                "No sales were recorded."));
        blocks.add(list(
                "Cancelled or taken back",
                r.cancels().stream()
                        .map(k -> new String[] {
                            ("cancelled".equals(k.kind())
                                            ? "Sale " + nz(k.saleNo()) + " cancelled"
                                            : "Goods taken back, " + nz(k.saleNo()))
                                    + " at " + TIME.format(k.at().atZone(zone)),
                            EveningText.money(cur, k.valueMinor()),
                            "By " + nz(k.by(), "someone") + ", sale by " + nz(k.seller(), "someone") + ", "
                                    + nz(k.shop())
                                    + (k.reason() == null || k.reason().isBlank()
                                            ? ""
                                            : ". " + k.reason().strip())
                        })
                        .toList(),
                "None today."));
        blocks.add(footer(FOOTER));
        return paginate(blocks);
    }

    /** How the day was paid, every shop together, and each shop's share of the sales. */
    private static Block paid(Report r) {
        String cur = r.currency();
        ShopDay t = r.total();
        boolean several = r.shops().size() > 1;
        int h = PAD + 62 + ways(t) + (several ? RULE + r.shops().size() * (50 + BAR) : 0) + PAD;
        return new Block(h, (c, top) -> {
            c.card(top, h, SURFACE, true);
            int x = MARGIN + PAD;
            int y = c.line("How it was paid", LARGE, INK, x, top + PAD, 62);
            y = waysOfPaying(c, t, cur, x, y);
            if (several) {
                y = c.rule(y);
                long most =
                        r.shops().stream().mapToLong(ShopDay::salesMinor).max().orElse(0);
                for (ShopDay s : r.shops()) {
                    y = c.row(s.name(), EveningText.money(cur, s.salesMinor()), BODY, BODY, INK, x, y, 50);
                    c.bar(x, y + 2, INNER, most <= 0 ? 0 : (double) Math.max(0, s.salesMinor()) / most);
                    y += BAR;
                }
            }
        });
    }

    private static Block shopCard(ShopDay s, String cur) {
        int h = PAD + 62 + 44 + 8 + ways(s) + RULE + 52 + cashHeight(s) + PAD;
        return new Block(h, (c, top) -> {
            c.card(top, h, SURFACE, true);
            int x = MARGIN + PAD;
            int y = top + PAD;
            y = c.row(s.name(), EveningText.money(cur, s.salesMinor()), LARGE, LARGE, INK, x, y, 62);
            y = c.line(compareWords(s), SMALL, MUTED, x, y, 44) + 8;
            y = waysOfPaying(c, s, cur, x, y);
            y = c.rule(y);
            y = c.row("Profit", EveningText.money(cur, s.profitMinor()), BODY_STRONG, BODY_STRONG, INK, x, y, 52);
            cashLines(c, s, cur, x, y);
        });
    }

    /** A titled list of rows: a name, its amount, a muted line under the name; {@code empty} when there are none. */
    private static Block list(String title, List<String[]> rows, String empty) {
        int h = PAD + TITLE + (rows.isEmpty() ? 50 : rows.size() * ITEM) + PAD;
        return new Block(h, (c, top) -> {
            c.card(top, h, SURFACE, true);
            int x = MARGIN + PAD;
            int y = c.line(title, LARGE, INK, x, top + PAD, TITLE);
            if (rows.isEmpty()) {
                c.line(empty, BODY, MUTED, x, y, 50);
            }
            for (String[] row : rows) {
                y = c.item(row[0], row[1], row[2], x, y);
            }
        });
    }

    /** One comparison of the hero: its arrow, then the change in words with the earlier day's sales. */
    private static int compareLine(Canvas c, String cur, long now, Compare then, boolean lastWeek, int x, int y) {
        String change = EveningText.change(now, then.salesMinor());
        String day = (lastWeek ? "last " : "") + EveningText.weekday(then.date());
        String text;
        int arrow;
        if (change == null) {
            text = "Nothing sold " + day + " to compare with";
            arrow = 0;
        } else {
            text = capitalise(change) + ("the same".equals(change) ? " as " : " than ") + day + ", "
                    + EveningText.money(cur, then.salesMinor());
            arrow = Integer.signum(EveningText.percent(now, then.salesMinor()));
        }
        c.arrow(x + 12, y + 25, arrow);
        return c.line(text, BODY, INK, x + 40, y, 50);
    }

    private static String compareWords(ShopDay s) {
        String a = EveningText.change(s.salesMinor(), s.yesterday().salesMinor());
        String b = EveningText.change(s.salesMinor(), s.lastWeek().salesMinor());
        String y = a == null
                ? "Nothing sold " + EveningText.weekday(s.yesterday().date())
                : capitalise(a)
                        + ("the same".equals(a) ? " as " : " than ")
                        + EveningText.weekday(s.yesterday().date());
        String w = b == null
                ? "nothing last " + EveningText.weekday(s.lastWeek().date())
                : b
                        + ("the same".equals(b) ? " as last " : " than last ")
                        + EveningText.weekday(s.lastWeek().date());
        return y + ", " + w;
    }

    private static int waysOfPaying(Canvas c, ShopDay s, String cur, int x, int y) {
        y = c.row("Cash", EveningText.money(cur, s.cashMinor()), BODY, BODY, INK, x, y, 50);
        y = c.row("Mobile money", EveningText.money(cur, s.mobileMoneyMinor()), BODY, BODY, INK, x, y, 50);
        y = c.row("Credit", EveningText.money(cur, s.creditMinor()), BODY, BODY, INK, x, y, 50);
        if (s.otherMinor() != 0) {
            y = c.row("Bank and other", EveningText.money(cur, s.otherMinor()), BODY, BODY, INK, x, y, 50);
        }
        return y;
    }

    private static int cashLines(Canvas c, ShopDay s, String cur, int x, int y) {
        y = c.row("Expenses", EveningText.money(cur, s.expensesMinor()), BODY, BODY, INK, x, y, 50);
        for (Expense e : s.expenses()) {
            y = c.row(e.category(), EveningText.money(cur, e.amountMinor()), SMALL, SMALL, MUTED, x + 28, y, 42);
        }
        y = c.row("Savings set aside", EveningText.money(cur, s.savingsMinor()), BODY, BODY, INK, x, y, 50);
        y = c.rule(y);
        y = c.row(
                "Cash expected in the drawer",
                EveningText.money(cur, s.cashExpectedMinor()),
                BODY_STRONG,
                BODY_STRONG,
                INK,
                x,
                y,
                52);
        y = c.row("Expected to bank", EveningText.money(cur, s.expectedToBankMinor()), BODY, BODY, INK, x, y, 50);
        return c.row("Banked", EveningText.money(cur, s.bankedMinor()), BODY, BODY, INK, x, y, 50);
    }

    // ---------------------------------------------------------------------------- heights, worked out before drawing

    private static int ways(ShopDay s) {
        return 3 * 50 + (s.otherMinor() != 0 ? 50 : 0);
    }

    private static final int BAR = 30;

    private static int cashHeight(ShopDay s) {
        return 50 + s.expenses().size() * 42 + 50 + RULE + 52 + 50 + 50;
    }

    static final String FOOTER = "Made by BMS from the shop records. Open Evening report in the app for any day.";

    private static final int RULE = 34;
    private static final int TITLE = 74;
    private static final int ITEM = 92;

    // ------------------------------------------------------------------------------------------------- the canvas

    /** Draws on {@code g}, or only lists the strings when {@code g} is null; lists every string either way. */
    private static final class Canvas {
        private final Graphics2D g;
        private final boolean paint;
        private final List<String> texts = new ArrayList<>();

        Canvas(Graphics2D g) {
            this.g = g;
            this.paint = g != null;
        }

        /** One line of text whose top is {@code y}; answers the top of the next line. */
        int line(String s, Font f, Color color, int x, int y, int lineHeight) {
            String fitted = fit(s, f, WIDTH - MARGIN - x - (x > MARGIN ? PAD : 0));
            text(fitted, f, color, x, baseline(f, y, lineHeight));
            return y + lineHeight;
        }

        /** A label on the left and its amount right aligned, on one line; a muted row is muted on both sides. */
        int row(String label, String amount, Font lf, Font af, Color color, int x, int y, int lineHeight) {
            int right = WIDTH - MARGIN - PAD;
            double aw = width(amount, af);
            int base = baseline(af, y, lineHeight);
            String fitted = fit(label, lf, (int) (right - x - aw - 24));
            // A plain row reads label grey, amount black; a strong row (a title, profit, the cash expected) is black on
            // both.
            Color labelColor = color == MUTED || lf == BODY ? MUTED : INK;
            text(fitted, lf, labelColor, x, base);
            text(amount, af, color, (int) Math.round(right - aw), base);
            return y + lineHeight;
        }

        /** A list row: the name and its amount, and a muted line under the name. */
        int item(String name, String amount, String under, int x, int y) {
            int right = WIDTH - MARGIN - PAD;
            double aw = width(amount, BODY_STRONG);
            int base = baseline(BODY, y, 50);
            text(fit(name, BODY, (int) (right - x - aw - 24)), BODY, INK, x, base);
            text(amount, BODY_STRONG, INK, (int) Math.round(right - aw), base);
            text(fit(under, SMALL, right - x), SMALL, MUTED, x, baseline(SMALL, y + 50, 38));
            return y + ITEM;
        }

        /** The hero amount: the money code smaller, then the figure in the display size, on one baseline. */
        int hero(String cur, long minor, int x, int y) {
            int base = baseline(DISPLAY, y, 124);
            String code = (minor < 0 ? "-" : "") + cur;
            text(code, LARGE, MUTED, x, base);
            int at = (int) Math.round(x + width(code, LARGE) + 16);
            text(EveningText.amount(Math.abs(minor)), DISPLAY, INK, at, base);
            return y + 124;
        }

        /** A full-width hairline inside a card, with room above and below. */
        int rule(int y) {
            if (paint) {
                g.setColor(BORDER);
                g.fillRect(MARGIN + PAD, y + 16, INNER, 2);
            }
            return y + RULE;
        }

        void card(int top, int height, Color fill, boolean edge) {
            if (!paint) {
                return;
            }
            RoundRectangle2D shape =
                    new RoundRectangle2D.Double(MARGIN, top, WIDTH - 2 * MARGIN, height, RADIUS * 2, RADIUS * 2);
            g.setColor(fill);
            g.fill(shape);
            if (edge) {
                g.setColor(BORDER);
                g.setStroke(new BasicStroke(2f));
                g.draw(shape);
            }
        }

        /** An arrow up, down, or a level bar for no change, in the text colour: the words beside it carry the meaning. */
        void arrow(int cx, int cy, int direction) {
            if (!paint) {
                return;
            }
            g.setColor(INK);
            if (direction == 0) {
                g.fillRect(cx - 10, cy - 2, 20, 5);
                return;
            }
            Path2D p = new Path2D.Double();
            if (direction > 0) {
                p.moveTo(cx - 12, cy + 8);
                p.lineTo(cx + 12, cy + 8);
                p.lineTo(cx, cy - 12);
            } else {
                p.moveTo(cx - 12, cy - 8);
                p.lineTo(cx + 12, cy - 8);
                p.lineTo(cx, cy + 12);
            }
            p.closePath();
            g.fill(p);
        }

        /** A share bar: the neutral track, filled in the one brand colour to {@code share} of its width. */
        void bar(int x, int y, int width, double share) {
            if (!paint) {
                return;
            }
            g.setColor(TINT);
            g.fill(new RoundRectangle2D.Double(x, y, width, 12, 12, 12));
            double w = Math.max(share > 0 ? 12 : 0, width * Math.min(1, share));
            g.setColor(BRAND);
            g.fill(new RoundRectangle2D.Double(x, y, w, 12, 12, 12));
        }

        void dot(int cx, int cy) {
            if (paint) {
                g.setColor(INK);
                g.fillOval(cx - 6, cy - 6, 12, 12);
            }
        }

        private void text(String s, Font f, Color color, int x, int base) {
            texts.add(s);
            if (paint) {
                g.setFont(f);
                g.setColor(color);
                g.drawString(s, x, base);
            }
        }

        private int baseline(Font f, int y, int lineHeight) {
            var m = f.getLineMetrics("Hg", FRC);
            return Math.round(y + (lineHeight - m.getAscent() - m.getDescent()) / 2f + m.getAscent());
        }
    }

    static double width(String s, Font f) {
        return f.getStringBounds(s, FRC).getWidth();
    }

    /** The string, cut with an ellipsis to fit {@code max} pixels. */
    static String fit(String s, Font f, int max) {
        String text = s == null ? "" : s.strip();
        if (width(text, f) <= max) {
            return text;
        }
        String cut = text;
        while (cut.length() > 1 && width(cut + "\u2026", f) > max) {
            cut = cut.substring(0, cut.length() - 1);
        }
        return cut.strip() + "\u2026";
    }

    /**
     * The text broken into lines of at most {@code max} pixels at spaces; a word wider than a line on its own is broken
     * where it must, so nothing is drawn past the card.
     */
    static List<String> wrap(String s, Font f, int max) {
        List<String> lines = new ArrayList<>();
        StringBuilder line = new StringBuilder();
        for (String word : (s == null ? "" : s.strip()).split("\\s+")) {
            if (word.isEmpty()) {
                continue;
            }
            String next = line.isEmpty() ? word : line + " " + word;
            if (width(next, f) <= max) {
                line.setLength(0);
                line.append(next);
                continue;
            }
            if (!line.isEmpty()) {
                lines.add(line.toString());
                line.setLength(0);
            }
            String rest = word;
            while (width(rest, f) > max) {
                int cut = rest.length() - 1;
                while (cut > 1 && width(rest.substring(0, cut), f) > max) {
                    cut--;
                }
                lines.add(rest.substring(0, cut));
                rest = rest.substring(cut);
            }
            line.append(rest);
        }
        if (!line.isEmpty()) {
            lines.add(line.toString());
        }
        return lines;
    }

    // ---------------------------------------------------------------------------------------------- files and fonts

    private static void hints(Graphics2D g) {
        g.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
        g.setRenderingHint(RenderingHints.KEY_TEXT_ANTIALIASING, RenderingHints.VALUE_TEXT_ANTIALIAS_ON);
        g.setRenderingHint(RenderingHints.KEY_FRACTIONALMETRICS, RenderingHints.VALUE_FRACTIONALMETRICS_ON);
        g.setRenderingHint(RenderingHints.KEY_RENDERING, RenderingHints.VALUE_RENDER_QUALITY);
        g.setRenderingHint(RenderingHints.KEY_STROKE_CONTROL, RenderingHints.VALUE_STROKE_PURE);
    }

    private static byte[] png(BufferedImage image) {
        try (ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            ImageIO.write(image, "png", out);
            return out.toByteArray();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    /** One page per picture, each the size of its picture (96 pixels to the inch), held losslessly, with an id from page one. */
    private static byte[] pdf(List<BufferedImage> images, byte[] png) {
        try (PDDocument doc = new PDDocument();
                ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            for (BufferedImage image : images) {
                float w = image.getWidth() * 0.75f;
                float h = image.getHeight() * 0.75f;
                PDPage page = new PDPage(new PDRectangle(w, h));
                doc.addPage(page);
                PDImageXObject picture = LosslessFactory.createFromImage(doc, image);
                try (PDPageContentStream content = new PDPageContentStream(doc, page)) {
                    content.drawImage(picture, 0, 0, w, h);
                }
            }
            doc.getDocumentInformation().setTitle("Evening report");
            doc.getDocumentInformation().setProducer("BMS Platform");
            byte[] id = MessageDigest.getInstance("SHA-256").digest(png);
            COSArray ids = new COSArray();
            ids.add(new COSString(java.util.Arrays.copyOf(id, 16)));
            ids.add(new COSString(java.util.Arrays.copyOf(id, 16)));
            doc.getDocument().getTrailer().setItem(COSName.ID, ids);
            doc.save(out);
            return out.toByteArray();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private static Font font(String weight) {
        try (InputStream in =
                EveningPicture.class.getResourceAsStream("/fonts/open-sans/OpenSans-" + weight + ".ttf")) {
            if (in == null) {
                throw new IllegalStateException("Open Sans " + weight + " is missing from the application");
            }
            return Font.createFont(Font.TRUETYPE_FONT, in);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        } catch (FontFormatException e) {
            throw new IllegalStateException(e);
        }
    }

    private static ZoneId zone(String id) {
        try {
            return id == null ? ZoneId.of("Africa/Kampala") : ZoneId.of(id);
        } catch (RuntimeException e) {
            return ZoneId.of("Africa/Kampala");
        }
    }

    private static String nz(String s) {
        return s == null ? "" : s;
    }

    private static String nz(String s, String otherwise) {
        return s == null || s.isBlank() ? otherwise : s;
    }

    private static String capitalise(String s) {
        return s.isEmpty() ? s : Character.toUpperCase(s.charAt(0)) + s.substring(1);
    }
}
