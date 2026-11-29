#include <jni.h>

#if defined(__aarch64__) && defined(__linux__)
#include <sys/auxv.h>
#ifndef HWCAP_ASIMDDP
#define HWCAP_ASIMDDP (1UL << 20)
#endif
#endif

extern "C" JNIEXPORT jboolean JNICALL
Java_com_chessticize_mobile_NativeStockfishEngineModule_nativeHasNeonDotProd(
    JNIEnv*,
    jclass) {
#if defined(__aarch64__) && defined(__linux__)
  const unsigned long hwcap = getauxval(AT_HWCAP);
  return (hwcap & HWCAP_ASIMDDP) != 0 ? JNI_TRUE : JNI_FALSE;
#else
  return JNI_FALSE;
#endif
}
