# Contributing

```bash
git clone https://github.com/Hadevs/quicksave && cd quicksave
npm install            # only for the type checker, the tool itself has no dependencies
npm test
npm run types
npm run test:ios       # makes a simulator of its own, and deletes it
example/android/build.sh && npm run test:android    # one emulator or phone has to be connected
```

The code is plain JavaScript with types in comments, so there is no build step.

| File | What it does |
| --- | --- |
| `src/cli.js` | commands, options, what is printed |
| `src/target.js`, `src/project.js` | which app on which device is meant |
| `src/engine.js` | save, load and undo, the same for both systems |
| `src/slots.js` | slots on the disk, export and import |
| `src/ios/index.js` | simulators, folders, UserDefaults |
| `src/ios/keychain.m`, `src/ios/keychain.js` | the keychain |
| `src/ios/macho.js`, `src/ios/plist.js` | entitlements out of a program, the output of `simctl` |
| `src/android/index.js` | everything about Android |

## Something did not come back

The most useful report says where the app keeps the thing that is missing: a file, UserDefaults, the keychain, the Keystore. `quicksave save x --json` shows what was found, and `~/.quicksave/ios/<app>/x` or `~/.quicksave/android/<app>/x` is the slot itself. Please never attach a slot of a real account.

A fix for a kind of data that gets lost should add it to the example app, so that the device tests look after it from then on.
