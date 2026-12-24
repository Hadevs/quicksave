# quicksave

Save slots for the app you are building. Save its state in the iOS simulator or on Android, and load it back when you need it: files, settings, and the login too.

![A terminal next to a phone: quicksave save gold, quicksave reset shows the first launch again, quicksave load gold brings the member with a full cart back](docs/demo.gif)

To look at one screen, you go through the onboarding, sign in, and fill the cart. Again. With quicksave you do it once.

```bash
npx github:Hadevs/quicksave save gold
npx github:Hadevs/quicksave load gold
```

There is nothing to add to the app. It works with Swift, Kotlin, React Native, Flutter, and anything else that ends up as an app.

## What it is good for

- **One screen, many times.** Get to the state once, save it, and load it after every try.
- **Bugs that are hard to repeat.** `quicksave export broken-cart` makes one file. Attach it to the bug, and your teammate has the same app with the same data: `quicksave load broken-cart.quicksave`.
- **The first launch.** `quicksave reset` empties the app without a new install, and `quicksave undo` returns to where you were.
- **Every screen size.** A slot saved on an iPhone loads on an iPad. `--device all` loads it on every running simulator that has the app.
- **UI tests and coding agents.** They start where the interesting part begins. `--json` is for them.

![Three devices: the first launch after quicksave reset, a gold member after quicksave load gold, and the same member on an iPad](docs/screens.png)

## Commands

| Command | |
| --- | --- |
| `quicksave save [name]` | save the app as it is now, it goes on running |
| `quicksave load [name]` | bring it back, and start the app |
| `quicksave load <file>` | load a file somebody sent you |
| `quicksave undo` | take back the last load, reset or undo on this device |
| `quicksave reset` | empty the app, as if it was just installed |
| `quicksave list` | all slots |
| `quicksave export <name>` | one file for a bug report or a teammate |
| `quicksave remove <name>` | delete a slot |

Without a name it is the slot `quick`, and saving to it never asks. A slot with a name is only replaced with `--force`.

quicksave finds the app by itself: the one your project builds, or the one that is running. When it cannot tell, it asks you to add `--app` or `--device` and shows what to type. `quicksave --help` has the rest.

To have it as a command: `npm install --global github:Hadevs/quicksave`

## What is in a slot

| | iOS simulator | Android, debug build |
| --- | --- | --- |
| Files and databases | yes | yes |
| Settings | UserDefaults | SharedPreferences, DataStore |
| Cookies and web storage | yes | yes |
| Shared with widgets and extensions | app groups | the same folder, so yes |
| Login | keychain | yes, see below for the Keystore |

Not in a slot, and not changed by a reset: permissions the person gave, push tokens the system keeps, photos and contacts, what a widget or an extension keeps in a folder of its own, keys in the Android Keystore, files on the shared storage of Android, and of course your server.

**A slot is a login.** Whoever has the file is signed in as that person. Export test accounts only, or leave the keychain out with `--no-keychain`. Tokens that an app keeps in its settings or files are still in there. On your computer slots are in `~/.quicksave`, open to you only.

## Limits

- **No real iPhones.** Apple lets nobody read the keychain of an app there, and without the login a slot is worth half. Android phones do work.
- **Android needs a debug build.** The system lets nobody into the data of a release build.
- **The Android Keystore stays on the device.** If the app encrypts its login with a key from there, the slot loads on the device it was saved on, until the app is uninstalled. On another device the app finds data it cannot read.
- **With a debugger attached** a save does not pause the app, because Xcode would keep it frozen. It works, but save when the app is not busy writing. A load restarts the app, so the debugger lets go of it.
- **Apps that share data.** An app group, or a keychain group, can belong to several of your apps. A load changes it for all of them. quicksave stops the ones that share an app group, and names them.
- **Older app, newer slot.** quicksave tells you when the slot comes from a newer version. Going the other way, your own migrations run, which is a good test for them.

## How it works

**iOS.** Simulated apps are normal processes of your Mac, and their data are normal folders. quicksave pauses the app, copies the folders, and lets it go on, so a database is never copied halfway through a write. The disk of a Mac makes such copies without using time or space.

Two things are not that easy. UserDefaults live in the memory of a system service, so quicksave asks that service to write them down first. And the keychain opens for the app alone. That is why quicksave compiles [a small program](src/ios/keychain.m) on your Mac, with the entitlements of your app, and runs it inside the simulator: for the keychain it is your app. It is compiled once per app, needs Xcode, and never leaves your computer.

**Android.** `run-as` works as the user of a debug build. quicksave pauses the app, streams its folder with `tar` over `adb`, and lets it go on.

Before every load the state that was there goes to a slot for `undo`, one for each device. If a load fails, that state is put back. Ctrl+C in the middle of a load waits until the app is whole again.

## Tested with

Every push runs the whole way, save, reset, load, undo, export, with a real app on emulators with Android 7, 8, 11 and 15 and on an iOS simulator. The app is in [example](example): it keeps its state in SQLite, settings, files, an app group, the keychain with five kinds of items, and the Android Keystore.

Not tried yet: Android phones over a cable. If you do, [tell me how it went](https://github.com/Hadevs/quicksave/issues).

Needs Node 20.12 or newer. For iOS a Mac with Xcode, for Android `adb` from the Android SDK, on a Mac or Linux. Windows does not work yet, because `adb` changes the bytes on the way there.

## License

[MIT](LICENSE)
