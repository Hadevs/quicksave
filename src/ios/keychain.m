// Saves and loads the keychain items of one app in the iOS simulator.
//
// quicksave compiles this file on your Mac together with the entitlements of the app, and runs it
// inside the simulator. The keychain then gives it the same items as the app, and no others.
//
//   keychain save <file>                     all items to a property list
//   keychain load <file> <groups> [<old>]    replace the items of the app with the ones in the file
//   keychain clear [<old>]                   remove the items of the app
//
// With <old>, the items there were are saved to that file first.

#import <Foundation/Foundation.h>
#import <LocalAuthentication/LocalAuthentication.h>
#import <Security/Security.h>

// How to ask for a person: Face ID, a passcode. Security.framework has these two, its headers do not.
extern CFDataRef SecAccessControlCopyData(SecAccessControlRef control);
extern SecAccessControlRef SecAccessControlCreateFromData(CFAllocatorRef allocator, CFDataRef data, CFErrorRef *error);
extern CFDictionaryRef SecAccessControlGetConstraints(SecAccessControlRef control);
static NSString *const controlKey = @"quicksave.accessControl";

static NSArray *classes(void) {
  return @[ (id)kSecClassGenericPassword, (id)kSecClassInternetPassword, (id)kSecClassKey, (id)kSecClassCertificate ];
}

// What an app can set itself. The rest (dates, hashes, row numbers) is made by the keychain.
static NSArray *attributes(void) {
  return @[
    (id)kSecAttrAccessGroup, (id)kSecAttrAccessible, (id)kSecAttrSynchronizable, (id)kSecAttrLabel,
    (id)kSecAttrAccount, (id)kSecAttrService, (id)kSecAttrGeneric, (id)kSecAttrDescription, (id)kSecAttrComment,
    (id)kSecAttrCreator, (id)kSecAttrType, (id)kSecAttrIsInvisible, (id)kSecAttrIsNegative,
    (id)kSecAttrServer, (id)kSecAttrSecurityDomain, (id)kSecAttrProtocol, (id)kSecAttrAuthenticationType,
    (id)kSecAttrPort, (id)kSecAttrPath,
    (id)kSecAttrKeyClass, (id)kSecAttrKeyType, (id)kSecAttrKeySizeInBits, (id)kSecAttrEffectiveKeySize,
    (id)kSecAttrApplicationLabel, (id)kSecAttrApplicationTag, (id)kSecAttrIsPermanent,
    (id)kSecAttrCanEncrypt, (id)kSecAttrCanDecrypt, (id)kSecAttrCanDerive, (id)kSecAttrCanSign,
    (id)kSecAttrCanVerify, (id)kSecAttrCanWrap, (id)kSecAttrCanUnwrap
  ];
}

static BOOL storable(id value) {
  return [value isKindOfClass:NSString.class] || [value isKindOfClass:NSNumber.class] || [value isKindOfClass:NSData.class];
}

static int save(NSString *path) {
  NSMutableArray *items = [NSMutableArray new];
  int skipped = 0;
  LAContext *quiet = [LAContext new];
  quiet.interactionNotAllowed = YES; // never ask for Face ID
  for (id class in classes()) {
    CFTypeRef found = NULL;
    OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)@{
      (id)kSecClass : class,
      (id)kSecMatchLimit : (id)kSecMatchLimitAll,
      (id)kSecAttrSynchronizable : (id)kSecAttrSynchronizableAny,
      (id)kSecReturnAttributes : @YES,
      (id)kSecReturnPersistentRef : @YES,
    }, &found);
    if (status == errSecItemNotFound) continue;
    if (status != errSecSuccess) {
      fprintf(stderr, "the keychain does not answer: %d\n", (int)status);
      return 1;
    }
    for (NSDictionary *item in (__bridge_transfer NSArray *)found) {
      // One by one: a single protected item must not spoil the others.
      CFTypeRef data = NULL;
      OSStatus read = SecItemCopyMatching((__bridge CFDictionaryRef)@{
        (id)kSecValuePersistentRef : item[(id)kSecValuePersistentRef],
        (id)kSecReturnData : @YES,
        (id)kSecUseAuthenticationContext : quiet,
      }, &data);
      NSData *value = read == errSecSuccess ? (__bridge_transfer NSData *)data : nil;
      if (read != errSecSuccess || (class != (id)kSecClassGenericPassword && class != (id)kSecClassInternetPassword && !value.length)) {
        skipped++;
        continue;
      }
      NSMutableDictionary *copy = [NSMutableDictionary dictionaryWithObject:class forKey:(id)kSecClass];
      for (id key in attributes())
        if (storable(item[key])) copy[key] = item[key];
      if (value) copy[(id)kSecValueData] = value;
      SecAccessControlRef control = (__bridge SecAccessControlRef)item[(id)kSecAttrAccessControl];
      if (control && SecAccessControlGetConstraints(control)) copy[controlKey] = (__bridge_transfer NSData *)SecAccessControlCopyData(control);
      [items addObject:copy];
    }
  }
  NSData *file = [NSPropertyListSerialization dataWithPropertyList:items format:NSPropertyListBinaryFormat_v1_0 options:0 error:nil];
  if (![NSFileManager.defaultManager createFileAtPath:path contents:file attributes:@{NSFilePosixPermissions : @0600}]) {
    fprintf(stderr, "cannot write %s\n", path.UTF8String);
    return 1;
  }
  printf("{\"saved\":%lu,\"skipped\":%d", (unsigned long)items.count, skipped);
  return 0;
}

static int clear(void) {
  for (id class in classes()) {
    OSStatus status = SecItemDelete((__bridge CFDictionaryRef)@{
      (id)kSecClass : class,
      (id)kSecAttrSynchronizable : (id)kSecAttrSynchronizableAny,
    });
    if (status != errSecSuccess && status != errSecItemNotFound) {
      fprintf(stderr, "the keychain does not let items go: %d\n", (int)status);
      return 1;
    }
  }
  return 0;
}

// A teammate signs with another team, and the team is the first part of the group: AAAA.com.example.app
static NSString *ownGroup(NSString *group, NSArray *own) {
  if (!group || [own containsObject:group]) return group;
  NSRange dot = [group rangeOfString:@"."];
  if (dot.location == NSNotFound) return nil;
  NSString *rest = [group substringFromIndex:dot.location];
  for (NSString *candidate in own) {
    NSRange start = [candidate rangeOfString:@"."];
    if (start.location != NSNotFound && [[candidate substringFromIndex:start.location] isEqual:rest]) return candidate;
  }
  return nil;
}

static int load(NSString *path, NSArray *own) {
  NSData *file = [NSData dataWithContentsOfFile:path];
  NSArray *items = file ? [NSPropertyListSerialization propertyListWithData:file options:0 format:NULL error:nil] : nil;
  if (![items isKindOfClass:NSArray.class]) {
    fprintf(stderr, "cannot read %s\n", path.UTF8String);
    return 1;
  }
  if (clear()) return 1;
  int added = 0, failed = 0;
  for (NSDictionary *item in items) {
    NSMutableDictionary *copy = [item mutableCopy];
    NSString *group = ownGroup(item[(id)kSecAttrAccessGroup], own);
    if (group) copy[(id)kSecAttrAccessGroup] = group;
    if (copy[controlKey]) {
      id control = (__bridge_transfer id)SecAccessControlCreateFromData(NULL, (__bridge CFDataRef)copy[controlKey], NULL);
      if (control) copy[(id)kSecAttrAccessControl] = control;
      if (control) [copy removeObjectForKey:(id)kSecAttrAccessible]; // the control has it inside
      [copy removeObjectForKey:controlKey];
    }
    OSStatus status = !group && item[(id)kSecAttrAccessGroup] ? errSecMissingEntitlement : SecItemAdd((__bridge CFDictionaryRef)copy, NULL);
    if (status == errSecSuccess) added++;
    else {
      failed++;
      fprintf(stderr, "an item was not added: %d\n", (int)status);
    }
  }
  printf("\"added\":%d,\"failed\":%d", added, failed);
  return 0;
}

// The answer is one line of JSON.
int main(int count, char **words) {
  @autoreleasepool {
    NSString *action = count > 1 ? @(words[1]) : @"";
    if ([action isEqual:@"save"] && count == 3) {
      if (save(@(words[2]))) return 1;
    } else if ([action isEqual:@"load"] && count >= 4) {
      if (count > 4 && save(@(words[4]))) return 1;
      printf(count > 4 ? "," : "{");
      if (load(@(words[2]), [@(words[3]) componentsSeparatedByString:@","])) return 1;
    } else if ([action isEqual:@"clear"]) {
      if (count > 2 && save(@(words[2]))) return 1;
      if (count == 2) printf("{");
      if (clear()) return 1;
    } else {
      fprintf(stderr, "save <file> | load <file> <groups> [<old>] | clear [<old>]\n");
      return 2;
    }
    printf("}\n");
    return 0;
  }
}
