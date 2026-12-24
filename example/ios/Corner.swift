// The example app: a small coffee shop that keeps its state in all the usual places.
//
//   UserDefaults        onboarding is done, the name
//   keychain            the login
//   SQLite              the cart
//   app group           beans, as if for a widget
//
// Two launch arguments replace a person: --play member buys coffee, --report prints the state.

import LocalAuthentication
import SQLite3
import SwiftUI

let group = UserDefaults(suiteName: "group.dev.quicksave.corner")!
let ink = Color(red: 0.09, green: 0.10, blue: 0.16)
let persimmon = Color(red: 0.96, green: 0.33, blue: 0.16)

struct Item: Identifiable, Codable {
  var id: String { name }
  let name: String, symbol: String, price: Double
}

// MARK: The login

enum Login {
  static let query: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: "corner", kSecAttrAccount: "session"]

  static var token: String? {
    get {
      var data: CFTypeRef?
      SecItemCopyMatching(query.merging([kSecReturnData: true]) { $1 } as CFDictionary, &data)
      return (data as? Data).map { String(decoding: $0, as: UTF8.self) }
    }
    set {
      SecItemDelete(query as CFDictionary)
      if let newValue { SecItemAdd(query.merging([kSecValueData: Data(newValue.utf8)]) { $1 } as CFDictionary, nil) }
    }
  }

  /// The less usual kinds of items, for the tests.
  static func addRareItems() -> [OSStatus] {
    var key: [CFString: Any] = [kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom, kSecAttrKeySizeInBits: 256]
    key[kSecPrivateKeyAttrs] = [kSecAttrIsPermanent: true, kSecAttrApplicationTag: Data("corner.key".utf8)] as [CFString: Any]
    let made = SecKeyCreateRandomKey(key as CFDictionary, nil)
    let face = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, .userPresence, nil)!
    return [
      SecItemAdd([kSecClass: kSecClassInternetPassword, kSecAttrServer: "corner.example", kSecAttrAccount: "nora", kSecValueData: Data("web".utf8)] as CFDictionary, nil),
      SecItemAdd([kSecClass: kSecClassGenericPassword, kSecAttrService: "cloud", kSecAttrAccount: "nora", kSecAttrSynchronizable: true, kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlock, kSecValueData: Data("sync".utf8)] as CFDictionary, nil),
      made == nil ? errSecParam : errSecSuccess,
      SecItemAdd([kSecClass: kSecClassGenericPassword, kSecAttrService: "face", kSecAttrAccessControl: face, kSecValueData: Data("face".utf8)] as CFDictionary, nil),
    ]
  }

  /// Whether an item asks for a person before it gives its value away.
  static func guarded(_ service: String) -> Bool {
    var found: CFTypeRef?
    SecItemCopyMatching([kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecReturnAttributes: true] as [CFString: Any] as CFDictionary, &found)
    guard let control = (found as? [CFString: Any])?[kSecAttrAccessControl] else { return false }
    if CommandLine.arguments.contains("--rare") { print("CONTROL \(control)") }
    return String(describing: control).contains("DeviceOwner")
  }

  static func rareItems() -> [String] {
    let quiet = LAContext()
    quiet.interactionNotAllowed = true
    func text(_ query: [CFString: Any]) -> String {
      var data: CFTypeRef?
      let status = SecItemCopyMatching(query.merging([kSecReturnData: true, kSecUseAuthenticationContext: quiet]) { $1 } as CFDictionary, &data)
      return (data as? Data).map { String(decoding: $0, as: UTF8.self) } ?? "\(status)"
    }
    var found: CFTypeRef?
    SecItemCopyMatching([kSecClass: kSecClassKey, kSecAttrApplicationTag: Data("corner.key".utf8), kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom, kSecReturnRef: true] as [CFString: Any] as CFDictionary, &found)
    let signs = found.map { SecKeyCreateSignature($0 as! SecKey, .ecdsaSignatureMessageX962SHA256, Data("hello".utf8) as CFData, nil) != nil } ?? false
    return [
      text([kSecClass: kSecClassInternetPassword, kSecAttrServer: "corner.example"]),
      text([kSecClass: kSecClassGenericPassword, kSecAttrService: "cloud", kSecAttrSynchronizable: true]),
      signs ? "signs" : "no key",
      text([kSecClass: kSecClassGenericPassword, kSecAttrService: "face"]),
      guarded("face") ? "guarded" : "open",
    ]
  }
}

// MARK: The cart

final class Cart {
  private var db: OpaquePointer?

  init() {
    let folder = URL.applicationSupportDirectory
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    sqlite3_open(folder.appending(path: "cart.sqlite").path, &db)
    run("PRAGMA journal_mode = WAL")
    run("CREATE TABLE IF NOT EXISTS cart (name TEXT PRIMARY KEY, symbol TEXT, price REAL)")
  }

  func add(_ item: Item) { run("INSERT OR REPLACE INTO cart VALUES ('\(item.name)', '\(item.symbol)', \(item.price))") }

  var items: [Item] {
    var row: OpaquePointer?, result: [Item] = []
    sqlite3_prepare_v2(db, "SELECT name, symbol, price FROM cart ORDER BY rowid", -1, &row, nil)
    while sqlite3_step(row) == SQLITE_ROW {
      result.append(Item(name: String(cString: sqlite3_column_text(row, 0)), symbol: String(cString: sqlite3_column_text(row, 1)), price: sqlite3_column_double(row, 2)))
    }
    sqlite3_finalize(row)
    return result
  }

  private func run(_ sql: String) { sqlite3_exec(db, sql, nil, nil, nil) }
}

// MARK: The app

@main
struct Corner: App {
  static let cart = Cart()

  init() {
    let words = CommandLine.arguments
    if words.contains("member") {
      UserDefaults.standard.set(true, forKey: "onboarded")
      UserDefaults.standard.set("Nora", forKey: "name")
      group.set(240, forKey: "beans")
      Login.token = "test-session-7f3a"
      Self.cart.add(Item(name: "Flat white", symbol: "cup.and.saucer.fill", price: 4.2))
      Self.cart.add(Item(name: "Cardamom bun", symbol: "birthday.cake.fill", price: 3.8))
      Self.cart.add(Item(name: "House beans, 250 g", symbol: "leaf.fill", price: 12.5))
      if words.contains("--rare") { print("RARE \(Login.addRareItems())") }
      print("PLAYED")
    }
    if words.contains("--report") {
      let state: [String: Any] = [
        "onboarded": UserDefaults.standard.bool(forKey: "onboarded"), "name": UserDefaults.standard.string(forKey: "name") ?? "",
        "beans": group.integer(forKey: "beans"), "token": Login.token ?? "", "cart": Self.cart.items.map(\.name), "rare": Login.rareItems(),
      ]
      print("STATE " + String(decoding: try! JSONSerialization.data(withJSONObject: state, options: .sortedKeys), as: UTF8.self))
      fflush(stdout)
      exit(0)
    }
    fflush(stdout)
  }

  var body: some Scene {
    WindowGroup {
      if UserDefaults.standard.bool(forKey: "onboarded"), Login.token != nil { Home() } else { Welcome() }
    }
  }
}

struct Welcome: View {
  var body: some View {
    VStack(alignment: .leading, spacing: 18) {
      HStack(spacing: 6) {
        Capsule().fill(.white).frame(width: 28, height: 6)
        ForEach(0..<3, id: \.self) { _ in Capsule().fill(.white.opacity(0.35)).frame(width: 12, height: 6) }
      }
      Spacer()
      Image(systemName: "cup.and.saucer.fill").font(.system(size: 120)).foregroundStyle(.white)
      Text("Coffee is\naround the\ncorner").font(.system(size: 52, weight: .heavy)).foregroundStyle(.white).minimumScaleFactor(0.6)
      Text("Step 1 of 4").font(.title3).foregroundStyle(.white.opacity(0.85))
      Spacer()
      Text("Continue").font(.title3.bold()).foregroundStyle(persimmon)
        .frame(maxWidth: .infinity).padding(.vertical, 18).background(.white, in: .rect(cornerRadius: 16))
      Text("Sign in").font(.headline).foregroundStyle(.white).frame(maxWidth: .infinity)
    }
    .padding(28).frame(maxWidth: 560).frame(maxWidth: .infinity, maxHeight: .infinity).background(persimmon)
  }
}

struct Home: View {
  let items = Corner.cart.items
  let name = UserDefaults.standard.string(forKey: "name") ?? ""

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 22) {
        Text("Hi, \(name)").font(.system(size: 40, weight: .heavy)).foregroundStyle(ink)
        VStack(alignment: .leading, spacing: 14) {
          HStack { Text("Gold member").font(.headline); Spacer(); Image(systemName: "star.fill") }
          Text("\(group.integer(forKey: "beans")) beans").font(.system(size: 44, weight: .heavy))
          ProgressView(value: 0.8).tint(.white)
          Text("60 more for a free coffee").font(.subheadline)
        }
        .foregroundStyle(.white).padding(22).background(persimmon, in: .rect(cornerRadius: 24))
        Text("Your cart").font(.title2.bold()).foregroundStyle(ink)
        ForEach(items) { item in
          HStack(spacing: 14) {
            Image(systemName: item.symbol).font(.title3).foregroundStyle(persimmon).frame(width: 48, height: 48).background(persimmon.opacity(0.12), in: .rect(cornerRadius: 12))
            Text(item.name).font(.headline).foregroundStyle(ink)
            Spacer()
            Text(item.price, format: .currency(code: "EUR")).foregroundStyle(ink.opacity(0.6)).monospacedDigit()
          }
        }
        Text("Order for \(items.map(\.price).reduce(0, +).formatted(.currency(code: "EUR")))").font(.title3.bold()).foregroundStyle(.white)
          .frame(maxWidth: .infinity).padding(.vertical, 18).background(ink, in: .rect(cornerRadius: 16))
      }
      .padding(24).frame(maxWidth: 640).frame(maxWidth: .infinity)
    }
    .background(.white).environment(\.colorScheme, .light)
  }
}
