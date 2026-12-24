package dev.quicksave.corner;

import android.app.Activity;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.LocalSocket;
import android.net.LocalSocketAddress;
import android.os.Bundle;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.util.Log;
import android.view.Gravity;
import android.view.ViewGroup;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.io.DataInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.security.KeyStore;
import java.util.ArrayList;
import java.util.List;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * The example app: a small coffee shop that keeps its state in all the usual places.
 * SharedPreferences: onboarding, the name, and the login, encrypted with a key of the Android Keystore.
 * SQLite: the cart. A plain file: the beans.
 *
 * Two extras replace a person: "play" buys coffee, "report" writes the state to the log.
 */
public class Main extends Activity {
  static final int INK = Color.rgb(23, 26, 41), PERSIMMON = Color.rgb(245, 84, 41);
  SharedPreferences settings;
  SQLiteDatabase cart;
  LocalSocket socket;

  @Override
  protected void onCreate(Bundle state) {
    super.onCreate(state);
    settings = getSharedPreferences("settings", MODE_PRIVATE);
    cart = openOrCreateDatabase("cart.db", MODE_ENABLE_WRITE_AHEAD_LOGGING, null);
    cart.execSQL("CREATE TABLE IF NOT EXISTS cart (name TEXT PRIMARY KEY, price REAL)");
    try {
      if (getIntent().hasExtra("play")) play();
      if (getIntent().hasExtra("report")) Log.i("Corner", "STATE " + getIntent().getStringExtra("report") + " " + report());
    } catch (Exception error) {
      Log.e("Corner", "FAILED", error);
    }
    getWindow().setStatusBarColor(settings.getBoolean("onboarded", false) ? Color.WHITE : PERSIMMON);
    setContentView(settings.getBoolean("onboarded", false) ? home() : welcome());
  }

  void play() throws Exception {
    settings.edit().putBoolean("onboarded", true).putString("name", "Nora").putString("token", encrypt("test-session-7f3a")).apply();
    cart.execSQL("INSERT OR REPLACE INTO cart VALUES ('Flat white', 4.2), ('Cardamom bun', 3.8), ('House beans, 250 g', 12.5)");
    try (FileOutputStream out = openFileOutput("it's 100% beans.txt", MODE_PRIVATE)) {
      out.write("240".getBytes());
    }
    try (FileOutputStream out = new FileOutputStream(new File(getCacheDir(), "menu.bin"))) {
      out.write(new byte[] {0, 10, 13, 26, -1, 10}); // bytes that a terminal likes to change
    }
    socket = new LocalSocket(); // some libraries leave one between the files, and it cannot be copied
    socket.bind(new LocalSocketAddress(new File(getFilesDir(), "socket").getPath(), LocalSocketAddress.Namespace.FILESYSTEM));
  }

  String report() throws Exception {
    File beans = new File(getFilesDir(), "it's 100% beans.txt"), menu = new File(getCacheDir(), "menu.bin");
    String token;
    try {
      token = settings.contains("token") ? decrypt(settings.getString("token", "")) : "";
    } catch (Exception error) {
      token = "locked";
    }
    return new JSONObject()
        .put("onboarded", settings.getBoolean("onboarded", false))
        .put("name", settings.getString("name", ""))
        .put("beans", beans.exists() ? new String(read(beans)) : "")
        .put("menu", menu.exists() ? Base64.encodeToString(read(menu), Base64.NO_WRAP) : "")
        .put("token", token)
        .put("cart", new JSONArray(items()))
        .toString();
  }

  static byte[] read(File file) throws Exception {
    byte[] bytes = new byte[(int) file.length()];
    try (DataInputStream in = new DataInputStream(new FileInputStream(file))) {
      in.readFully(bytes);
    }
    return bytes;
  }

  List<String> items() {
    List<String> names = new ArrayList<>();
    try (Cursor row = cart.rawQuery("SELECT name FROM cart ORDER BY rowid", null)) {
      while (row.moveToNext()) names.add(row.getString(0));
    }
    return names;
  }

  // The key never leaves the Keystore of this device.

  java.security.Key key() throws Exception {
    KeyStore store = KeyStore.getInstance("AndroidKeyStore");
    store.load(null);
    if (!store.containsAlias("login")) {
      KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
      generator.init(new KeyGenParameterSpec.Builder("login", KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
      generator.generateKey();
    }
    return store.getKey("login", null);
  }

  String encrypt(String text) throws Exception {
    Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
    cipher.init(Cipher.ENCRYPT_MODE, key());
    return Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP) + ":" + Base64.encodeToString(cipher.doFinal(text.getBytes()), Base64.NO_WRAP);
  }

  String decrypt(String text) throws Exception {
    String[] parts = text.split(":");
    Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
    cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
    return new String(cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)));
  }

  // The two screens.

  LinearLayout welcome() {
    LinearLayout page = page(PERSIMMON);
    page.setGravity(Gravity.CENTER_VERTICAL);
    page.addView(text("Coffee is\naround the\ncorner", 48, Color.WHITE, true));
    page.addView(text("Step 1 of 4", 18, Color.WHITE, false));
    page.addView(card(Color.WHITE, text("Continue", 20, PERSIMMON, true)));
    return page;
  }

  LinearLayout home() {
    LinearLayout page = page(Color.WHITE);
    page.addView(text("Hi, " + settings.getString("name", ""), 38, INK, true));
    page.addView(card(PERSIMMON, text("Gold member", 17, Color.WHITE, true), text("240 beans", 42, Color.WHITE, true), text("60 more for a free coffee", 15, Color.WHITE, false)));
    page.addView(text("Your cart", 22, INK, true));
    for (String name : items()) page.addView(text(name, 18, INK, false));
    page.addView(card(INK, text("Order for €20.50", 19, Color.WHITE, true)));
    return page;
  }

  LinearLayout page(int color) {
    LinearLayout page = new LinearLayout(this);
    page.setOrientation(LinearLayout.VERTICAL);
    page.setBackgroundColor(color);
    page.setPadding(dp(24), dp(56), dp(24), dp(32));
    return page;
  }

  LinearLayout card(int color, TextView... lines) {
    LinearLayout card = new LinearLayout(this);
    card.setOrientation(LinearLayout.VERTICAL);
    GradientDrawable shape = new GradientDrawable();
    shape.setColor(color);
    shape.setCornerRadius(dp(20));
    card.setBackground(shape);
    card.setPadding(dp(20), dp(12), dp(20), dp(12));
    LinearLayout.LayoutParams size = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
    size.setMargins(0, dp(16), 0, dp(16));
    card.setLayoutParams(size);
    for (TextView line : lines) card.addView(line);
    return card;
  }

  TextView text(String words, int size, int color, boolean bold) {
    TextView view = new TextView(this);
    view.setText(words);
    view.setTextSize(size);
    view.setTextColor(color);
    view.setPadding(0, dp(6), 0, dp(6));
    if (bold) view.setTypeface(Typeface.create("sans-serif-black", Typeface.NORMAL));
    return view;
  }

  int dp(int size) {
    return Math.round(size * getResources().getDisplayMetrics().density);
  }
}
