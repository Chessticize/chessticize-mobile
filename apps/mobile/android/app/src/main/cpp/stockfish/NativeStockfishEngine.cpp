#include <jni.h>

#include <memory>
#include <string>
#include <utility>

#include "StockfishRunner.h"

using Chessticize::StockfishBridge::StockfishRunner;

namespace {

JavaVM* javaVm = nullptr;

// Keep each Stockfish search thread attached to the JVM as a daemon thread for
// the lifetime of the thread instead of paying Attach/DetachCurrentThread on
// every emitted UCI line.
struct ThreadLocalJniAttachment {
  JNIEnv* env = nullptr;
  bool attachedByUs = false;

  JNIEnv* get() {
    if (env != nullptr) {
      return env;
    }
    if (javaVm == nullptr) {
      return nullptr;
    }
    const jint state = javaVm->GetEnv(reinterpret_cast<void**>(&env), JNI_VERSION_1_6);
    if (state == JNI_OK) {
      return env;
    }
    if (state != JNI_EDETACHED ||
        javaVm->AttachCurrentThreadAsDaemon(&env, nullptr) != JNI_OK) {
      env = nullptr;
      return nullptr;
    }
    attachedByUs = true;
    return env;
  }

  ~ThreadLocalJniAttachment() {
    if (attachedByUs && javaVm != nullptr) {
      javaVm->DetachCurrentThread();
    }
  }
};

JNIEnv* currentThreadEnv() {
  thread_local ThreadLocalJniAttachment attachment;
  return attachment.get();
}

std::string toStdString(JNIEnv* environment, jstring value) {
  if (value == nullptr) {
    return {};
  }
  const char* characters = environment->GetStringUTFChars(value, nullptr);
  std::string result = characters == nullptr ? std::string() : std::string(characters);
  if (characters != nullptr) {
    environment->ReleaseStringUTFChars(value, characters);
  }
  return result;
}

class JavaLineEmitter {
 public:
  JavaLineEmitter(JNIEnv* environment, jobject module, jint workerId) :
      moduleReference(environment->NewGlobalRef(module)),
      workerId_(workerId) {
    jclass moduleClass = environment->GetObjectClass(module);
    if (workerId_ == 0) {
      emitMethod = environment->GetMethodID(moduleClass, "emitLine", "(Ljava/lang/String;)V");
    } else {
      emitWorkerMethod =
          environment->GetMethodID(moduleClass, "emitWorkerLine", "(ILjava/lang/String;)V");
    }
    environment->DeleteLocalRef(moduleClass);
  }

  ~JavaLineEmitter() {
    JNIEnv* environment = currentThreadEnv();
    if (environment != nullptr && moduleReference != nullptr) {
      environment->DeleteGlobalRef(moduleReference);
    }
  }

  void emit(const std::string& line) const {
    JNIEnv* environment = currentThreadEnv();
    if (environment == nullptr || moduleReference == nullptr) {
      return;
    }
    jstring nativeLine = environment->NewStringUTF(line.c_str());
    if (workerId_ == 0) {
      if (emitMethod != nullptr) {
        environment->CallVoidMethod(moduleReference, emitMethod, nativeLine);
      }
    } else if (emitWorkerMethod != nullptr) {
      environment->CallVoidMethod(moduleReference, emitWorkerMethod, workerId_, nativeLine);
    }
    environment->DeleteLocalRef(nativeLine);
    if (environment->ExceptionCheck()) {
      environment->ExceptionClear();
    }
  }

 private:
  jobject moduleReference;
  jint workerId_;
  jmethodID emitMethod = nullptr;
  jmethodID emitWorkerMethod = nullptr;
};

StockfishRunner* runnerFromHandle(jlong handle) {
  return reinterpret_cast<StockfishRunner*>(handle);
}

}  // namespace

JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM* vm, void*) {
  javaVm = vm;
  return JNI_VERSION_1_6;
}

extern "C" JNIEXPORT jlong JNICALL
Java_com_chessticize_mobile_NativeStockfishEngineModule_nativeCreate(
    JNIEnv* environment,
    jobject module,
    jstring bigNetworkPath,
    jstring smallNetworkPath) {
  auto emitter = std::make_shared<JavaLineEmitter>(environment, module, 0);
  auto runner = std::make_unique<StockfishRunner>(
      [emitter](std::string line) {
        emitter->emit(line);
      },
      toStdString(environment, bigNetworkPath),
      toStdString(environment, smallNetworkPath));
  return reinterpret_cast<jlong>(runner.release());
}

extern "C" JNIEXPORT jlong JNICALL
Java_com_chessticize_mobile_NativeStockfishEngineModule_nativeSpawnSharedWorker(
    JNIEnv* environment,
    jobject module,
    jlong primaryHandle,
    jint workerId,
    jint threads,
    jint hashMb) {
  StockfishRunner* primary = runnerFromHandle(primaryHandle);
  if (primary == nullptr) {
    return 0;
  }
  auto emitter = std::make_shared<JavaLineEmitter>(environment, module, workerId);
  auto worker = primary->spawnSharedWorker(
      [emitter](std::string line) {
        emitter->emit(line);
      },
      threads > 0 ? static_cast<unsigned int>(threads) : 1u,
      hashMb > 0 ? static_cast<unsigned int>(hashMb) : 16u);
  return reinterpret_cast<jlong>(worker.release());
}

extern "C" JNIEXPORT jint JNICALL
Java_com_chessticize_mobile_NativeStockfishEngineModule_nativeRecommendedBatchWorkers(
    JNIEnv*,
    jobject) {
  return static_cast<jint>(StockfishRunner::recommendedBatchWorkers());
}

extern "C" JNIEXPORT void JNICALL
Java_com_chessticize_mobile_NativeStockfishEngineModule_nativeSend(
    JNIEnv* environment,
    jobject,
    jlong handle,
    jstring command) {
  StockfishRunner* runner = runnerFromHandle(handle);
  if (runner != nullptr) {
    runner->handle(toStdString(environment, command));
  }
}

extern "C" JNIEXPORT void JNICALL
Java_com_chessticize_mobile_NativeStockfishEngineModule_nativeDestroy(
    JNIEnv*,
    jobject,
    jlong handle) {
  delete runnerFromHandle(handle);
}
