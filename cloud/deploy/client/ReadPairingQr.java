import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.RGBLuminanceSource;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HexFormat;

class ReadPairingQr {
    public static void main(String[] args) throws Exception {
        var input = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        String[] rows = input.lines().map(line -> line.replaceAll("\\x1b\\[[0-9;]*m", ""))
            .filter(line -> !line.isEmpty()).toArray(String[]::new);
        int width = rows[0].length();
        if (width < 23 || width > 179 || rows.length * 2 != width + 1) {
            throw new IllegalArgumentException("Invalid QR dimensions");
        }
        int scale = 5;
        int side = (width + 8) * scale;
        int[] pixels = new int[side * side];
        Arrays.fill(pixels, 0xffffff);
        for (int y = 0; y < width - 1; y++) {
            String row = rows[y / 2];
            if (row.length() != width) throw new IllegalArgumentException("Incomplete QR row");
            for (int x = 0; x < width; x++) {
                char value = row.charAt(x);
                if (value != '\u2588' && value != (y % 2 == 0 ? '\u2580' : '\u2584')) continue;
                for (int dy = 0; dy < scale; dy++) {
                    int offset = ((y + 4) * scale + dy) * side + (x + 4) * scale;
                    Arrays.fill(pixels, offset, offset + scale, 0);
                }
            }
        }
        var bitmap = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(side, side, pixels)));
        var content = new QRCodeReader().decode(bitmap, java.util.Map.of(DecodeHintType.PURE_BARCODE, true)).getText();
        var digest = MessageDigest.getInstance("SHA-256").digest(content.getBytes(StandardCharsets.UTF_8));
        System.out.println(HexFormat.of().formatHex(digest));
    }
}
