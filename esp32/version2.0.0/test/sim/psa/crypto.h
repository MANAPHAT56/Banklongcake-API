// ส่วนของ PSA Crypto ที่เฟิร์มแวร์ใช้ คำนวณจริงด้วยคำสั่ง openssl ใน container
#pragma once
#include "../Arduino.h"
typedef int psa_status_t;
typedef int psa_key_id_t;
typedef int psa_algorithm_t;
struct psa_key_attributes_t {};
struct psa_hash_operation_t { std::string data; };
#define PSA_SUCCESS 0
#define PSA_KEY_ATTRIBUTES_INIT {}
#define PSA_HASH_OPERATION_INIT {}
#define PSA_ALG_SHA_256 0
#define PSA_ALG_ECDSA(x) (x)
#define PSA_KEY_TYPE_ECC_PUBLIC_KEY(x) (x)
#define PSA_ECC_FAMILY_SECP_R1 0
#define PSA_KEY_USAGE_VERIFY_HASH 0
inline std::string simKey;
inline void simWrite(const char* path, const std::string& s) { std::ofstream(path, std::ios::binary) << s; }
inline void psa_set_key_type(psa_key_attributes_t*, int) {}
inline void psa_set_key_usage_flags(psa_key_attributes_t*, int) {}
inline void psa_set_key_algorithm(psa_key_attributes_t*, int) {}
inline int psa_crypto_init() { return 0; }
inline int psa_hash_compute(int, const uint8_t* in, size_t n, uint8_t* out, size_t, size_t* length) {
  simWrite("/tmp/hash_in", std::string((const char*)in, n));
  if (system("openssl dgst -sha256 -binary -out /tmp/hash_out /tmp/hash_in")) return -1;
  std::ifstream("/tmp/hash_out", std::ios::binary).read((char*)out, 32);
  *length = 32;
  return 0;
}
inline int psa_hash_setup(psa_hash_operation_t* o, int) { o->data.clear(); return 0; }
inline int psa_hash_update(psa_hash_operation_t* o, const uint8_t* d, size_t n) { o->data.append((const char*)d, n); return 0; }
inline int psa_hash_finish(psa_hash_operation_t* o, uint8_t* out, size_t s, size_t* n) { return psa_hash_compute(0, (const uint8_t*)o->data.data(), o->data.size(), out, s, n); }
inline int psa_hash_abort(psa_hash_operation_t*) { return 0; }
inline int psa_import_key(psa_key_attributes_t*, const uint8_t* k, size_t n, int*) { simKey.assign((const char*)k, n); return 0; }
inline int psa_destroy_key(int) { return 0; }
inline int psa_verify_hash(int, int, const uint8_t* hash, size_t n, const uint8_t* sig, size_t) {
  // หัว SPKI ของ P-256 ตามด้วยจุดของกุญแจ, ลายเซ็น r||s แปลงเป็น DER
  static const char spki[] = "\x30\x59\x30\x13\x06\x07\x2a\x86\x48\xce\x3d\x02\x01\x06\x08\x2a\x86\x48\xce\x3d\x03\x01\x07\x03\x42\x00";
  simWrite("/tmp/key.der", std::string(spki, sizeof(spki) - 1) + simKey);
  simWrite("/tmp/digest", std::string((const char*)hash, n));
  std::string body;
  for (int i = 0; i < 2; i++) {
    std::string v((const char*)sig + i * 32, 32);
    while (v.size() > 1 && v[0] == 0 && !(v[1] & 0x80)) v.erase(0, 1);
    if (v[0] & 0x80) v.insert(0, 1, '\0');
    body += std::string("\x02") + (char)v.size() + v;
  }
  simWrite("/tmp/sig.der", std::string("\x30") + (char)body.size() + body);
  return system("openssl pkeyutl -verify -pubin -keyform DER -inkey /tmp/key.der -in /tmp/digest -sigfile /tmp/sig.der >/dev/null 2>&1") ? -1 : 0;
}
