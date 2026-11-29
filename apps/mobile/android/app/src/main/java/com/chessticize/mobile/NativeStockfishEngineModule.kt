package com.chessticize.mobile

import android.app.ActivityManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.PowerManager
import android.system.Os
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableNativeMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.uimanager.ViewManager
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import org.json.JSONObject

private const val STOCKFISH_LINE_EVENT = "StockfishEngineLine"
private const val STOCKFISH_WORKER_LINE_EVENT = "StockfishWorkerLine"
private const val STOCKFISH_BATCH_LIMIT_EVENT = "StockfishBatchLimitChanged"
private const val FLAGSHIP_MIN_MEMORY_BYTES = 5_500L * 1024L * 1024L
private const val STOCKFISH_NNUE_ASSET_DIRECTORY = "stockfish"
private const val STOCKFISH_NNUE_STORAGE_DIRECTORY = "stockfish-nnue"
private val STOCKFISH_NNUE_FILE_PATTERN = Regex("^nn-([a-f0-9]{12})\\.nnue$")

private data class StockfishNnueAsset(
  val fileName: String,
) {
  val assetPath: String = "$STOCKFISH_NNUE_ASSET_DIRECTORY/$fileName"
  val digestPrefix: String = checkNotNull(STOCKFISH_NNUE_FILE_PATTERN.matchEntire(fileName)) {
    "Invalid canonical Stockfish NNUE filename: $fileName"
  }.groupValues[1]
}

private data class WorkerSlot(
  val executor: ExecutorService,
  val handle: Long,
)

class NativeStockfishEngineModule(
  reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext), LifecycleEventListener {
  private val engineExecutor: ExecutorService =
    Executors.newSingleThreadExecutor { runnable ->
      Thread(runnable, "chessticize-stockfish").apply { isDaemon = true }
    }
  private var nativeHandle: Long = 0
  private val workers = ConcurrentHashMap<Int, WorkerSlot>()
  private val lastEmittedBatchLimit = AtomicInteger(-1)
  private var thermalListener: Any? = null
  private var powerSaveReceiver: BroadcastReceiver? = null

  init {
    reactContext.addLifecycleEventListener(this)
    registerThermalAndPowerMonitors(reactContext)
  }

  private fun computeRecommendedBatchWorkers(): Int {
    val cores = Runtime.getRuntime().availableProcessors()
    val totalMemBytes = runCatching {
      val am = reactApplicationContext.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
      val memInfo = ActivityManager.MemoryInfo()
      if (am != null) {
        am.getMemoryInfo(memInfo)
        memInfo.totalMem
      } else {
        0L
      }
    }.getOrDefault(0L)

    val baseWorkers = when {
      cores >= 8 && totalMemBytes >= FLAGSHIP_MIN_MEMORY_BYTES -> 4
      cores >= 6 -> 3
      cores >= 4 -> 2
      else -> 1
    }

    val powerManager =
      reactApplicationContext.getSystemService(Context.POWER_SERVICE) as? PowerManager
        ?: return baseWorkers

    if (powerManager.isPowerSaveMode) {
      return 1
    }

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      val thermal = powerManager.currentThermalStatus
      if (thermal >= PowerManager.THERMAL_STATUS_SEVERE) {
        return 1
      }
      if (thermal >= PowerManager.THERMAL_STATUS_MODERATE) {
        return minOf(baseWorkers, 2)
      }
    }

    return baseWorkers
  }

  @Suppress("DEPRECATION")
  private fun maybeEmitBatchLimitChanged() {
    val next = computeRecommendedBatchWorkers()
    val prev = lastEmittedBatchLimit.getAndSet(next)
    if (prev == next || prev < 0) {
      return
    }
    runCatching {
      val payload = WritableNativeMap().apply { putInt("recommendedWorkers", next) }
      reactApplicationContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit(STOCKFISH_BATCH_LIMIT_EVENT, payload)
    }
  }

  private fun registerThermalAndPowerMonitors(context: ReactApplicationContext) {
    lastEmittedBatchLimit.set(computeRecommendedBatchWorkers())
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      runCatching {
        val powerManager = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
        if (powerManager != null) {
          val listener = PowerManager.OnThermalStatusChangedListener {
            maybeEmitBatchLimitChanged()
          }
          powerManager.addThermalStatusListener(listener)
          thermalListener = listener
        }
      }
    }
    runCatching {
      val receiver = object : BroadcastReceiver() {
        override fun onReceive(ctx: Context?, intent: Intent?) {
          if (intent?.action == PowerManager.ACTION_POWER_SAVE_MODE_CHANGED) {
            maybeEmitBatchLimitChanged()
          }
        }
      }
      val filter = IntentFilter(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
      } else {
        @Suppress("UnspecifiedRegisterReceiverFlag")
        context.registerReceiver(receiver, filter)
      }
      powerSaveReceiver = receiver
    }
  }

  private fun unregisterThermalAndPowerMonitors() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      val listener = thermalListener as? PowerManager.OnThermalStatusChangedListener
      thermalListener = null
      if (listener != null) {
        runCatching {
          val powerManager =
            reactApplicationContext.getSystemService(Context.POWER_SERVICE) as? PowerManager
          powerManager?.removeThermalStatusListener(listener)
        }
      }
    }
    val receiver = powerSaveReceiver
    powerSaveReceiver = null
    if (receiver != null) {
      runCatching {
        reactApplicationContext.unregisterReceiver(receiver)
      }
    }
  }

  override fun getName(): String = "NativeStockfishEngine"

  private fun ensurePrimaryStartedLocked(): Boolean {
    // A retained JS runtime uses this signal to repeat the UCI handshake
    // after Activity destruction has torn down the native runner.
    val created = nativeHandle == 0L
    if (created) {
      ensureNativeLibraryLoaded()
      val (bigNetwork, smallNetwork) = materializeBundledNetworks(reactApplicationContext)
      nativeHandle = nativeCreate(bigNetwork.absolutePath, smallNetwork.absolutePath)
      check(nativeHandle != 0L) { "The on-device engine could not be initialized." }
    }
    return created
  }

  @ReactMethod
  fun start(promise: Promise) {
    engineExecutor.execute {
      try {
        val created = ensurePrimaryStartedLocked()
        promise.resolve(created)
      } catch (error: Throwable) {
        if (nativeHandle != 0L) {
          nativeDestroy(nativeHandle)
          nativeHandle = 0
        }
        promise.reject(
          "stockfish_start_failed",
          "Stockfish could not load its bundled NNUE assets. Retry analysis; reinstall the app if the problem continues.",
          error,
        )
      }
    }
  }

  @ReactMethod
  fun getRecommendedBatchWorkers(promise: Promise) {
    engineExecutor.execute {
      try {
        val recommended = computeRecommendedBatchWorkers()
        lastEmittedBatchLimit.set(recommended)
        promise.resolve(recommended)
      } catch (_: Throwable) {
        val cores = Runtime.getRuntime().availableProcessors()
        promise.resolve(if (cores >= 6) 3 else if (cores >= 4) 2 else 1)
      }
    }
  }

  @ReactMethod
  fun startWorker(workerId: Int, threads: Int, hashMb: Int, promise: Promise) {
    engineExecutor.execute {
      try {
        val primaryCreated = ensurePrimaryStartedLocked()
        if (workerId <= 0) {
          promise.resolve(primaryCreated)
          return@execute
        }
        if (workers.containsKey(workerId)) {
          promise.resolve(false)
          return@execute
        }
        val workerHandle = nativeSpawnSharedWorker(
          nativeHandle,
          workerId,
          threads.coerceAtLeast(1),
          hashMb.coerceAtLeast(1),
        )
        check(workerHandle != 0L) { "Could not create shared Stockfish worker $workerId." }
        val workerExecutor = Executors.newSingleThreadExecutor { runnable ->
          Thread(runnable, "chessticize-stockfish-w$workerId").apply { isDaemon = true }
        }
        workers[workerId] = WorkerSlot(workerExecutor, workerHandle)
        promise.resolve(true)
      } catch (error: Throwable) {
        promise.reject(
          "stockfish_worker_start_failed",
          error.message ?: "Could not start Stockfish worker.",
          error,
        )
      }
    }
  }

  @ReactMethod
  fun send(command: String) {
    engineExecutor.execute {
      if (nativeHandle != 0L) {
        nativeSend(nativeHandle, command)
      }
    }
  }

  @ReactMethod
  fun sendToWorker(workerId: Int, command: String) {
    if (workerId <= 0) {
      send(command)
      return
    }
    val slot = workers[workerId] ?: return
    if (slot.executor.isShutdown) {
      return
    }
    slot.executor.execute {
      nativeSend(slot.handle, command)
    }
  }

  @ReactMethod
  fun terminateWorker(workerId: Int) {
    if (workerId <= 0) {
      return
    }
    val slot = workers.remove(workerId) ?: return
    if (!slot.executor.isShutdown) {
      slot.executor.execute {
        nativeDestroy(slot.handle)
      }
      slot.executor.shutdown()
    }
  }

  @ReactMethod
  fun terminate() {
    enqueueDestroy()
  }

  @ReactMethod
  fun addListener(eventName: String) = Unit

  @ReactMethod
  fun removeListeners(count: Double) = Unit

  @Suppress("DEPRECATION")
  fun emitLine(line: String) {
    val payload = WritableNativeMap().apply { putString("line", line) }
    reactApplicationContext
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit(STOCKFISH_LINE_EVENT, payload)
  }

  @Suppress("DEPRECATION")
  fun emitWorkerLine(workerId: Int, line: String) {
    val payload = WritableNativeMap().apply {
      putInt("workerId", workerId)
      putString("line", line)
    }
    reactApplicationContext
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit(STOCKFISH_WORKER_LINE_EVENT, payload)
  }

  override fun onHostResume() = Unit

  override fun onHostPause() {
    engineExecutor.execute {
      if (nativeHandle != 0L) {
        nativeSend(nativeHandle, "stop")
      }
    }
  }

  override fun onHostDestroy() {
    enqueueDestroy()
  }

  override fun invalidate() {
    reactApplicationContext.removeLifecycleEventListener(this)
    unregisterThermalAndPowerMonitors()
    enqueueDestroy()
    engineExecutor.shutdown()
    super.invalidate()
  }

  private fun tearDownAllWorkers() {
    val ids = workers.keys.toList()
    for (id in ids) {
      val slot = workers.remove(id) ?: continue
      if (!slot.executor.isShutdown) {
        slot.executor.execute {
          nativeDestroy(slot.handle)
        }
        slot.executor.shutdown()
      }
    }
  }

  private fun enqueueDestroy() {
    tearDownAllWorkers()
    if (engineExecutor.isShutdown) {
      return
    }
    engineExecutor.execute {
      if (nativeHandle != 0L) {
        nativeDestroy(nativeHandle)
        nativeHandle = 0
      }
    }
  }

  private external fun nativeCreate(bigNetworkPath: String, smallNetworkPath: String): Long
  private external fun nativeSpawnSharedWorker(
    primaryHandle: Long,
    workerId: Int,
    threads: Int,
    hashMb: Int,
  ): Long
  private external fun nativeRecommendedBatchWorkers(): Int
  private external fun nativeSend(handle: Long, command: String)
  private external fun nativeDestroy(handle: Long)

  private companion object {
    @Volatile
    private var nativeLibraryLoaded = false

    @JvmStatic
    private external fun nativeHasNeonDotProd(): Boolean

    @Synchronized
    fun materializeBundledNetworks(
      reactContext: ReactApplicationContext,
    ): Pair<File, File> {
      val networks = readCanonicalNnueAssets(reactContext)
      return Pair(
        materializeBundledNetwork(reactContext, networks[0]),
        materializeBundledNetwork(reactContext, networks[1]),
      )
    }

    private fun readCanonicalNnueAssets(
      reactContext: ReactApplicationContext,
    ): List<StockfishNnueAsset> {
      val manifest = reactContext.assets.open("stockfish/stockfish-artifacts.json")
        .bufferedReader()
        .use { reader -> JSONObject(reader.readText()) }
      val paths = manifest.getJSONArray("nnue")
      check(paths.length() == 2) {
        "The Stockfish artifact manifest must declare the big and small NNUE networks."
      }
      return List(paths.length()) { index ->
        StockfishNnueAsset(File(paths.getString(index)).name)
      }
    }

    private fun materializeBundledNetwork(
      reactContext: ReactApplicationContext,
      asset: StockfishNnueAsset,
    ): File {
      val directory = File(reactContext.noBackupFilesDir, STOCKFISH_NNUE_STORAGE_DIRECTORY)
      check(directory.isDirectory || directory.mkdirs()) {
        "Could not create private Stockfish NNUE storage."
      }

      val target = File(directory, asset.fileName)
      if (isCanonicalNetworkFile(target, asset.digestPrefix)) {
        return target
      }

      if (target.exists()) {
        check(target.delete()) { "Could not replace an invalid Stockfish NNUE file." }
      }
      verificationMarkerFile(target).delete()

      val temp = File.createTempFile("${asset.fileName}.", ".tmp", directory)
      try {
        reactContext.assets.open(asset.assetPath).use { input ->
          FileOutputStream(temp).use { output ->
            input.copyTo(output)
            output.fd.sync()
          }
        }
        check(isCanonicalNetworkFile(temp, asset.digestPrefix, useMarkerCache = false)) {
          "Bundled Stockfish NNUE asset ${asset.fileName} failed its content check."
        }
        Os.rename(temp.absolutePath, target.absolutePath)
        check(isCanonicalNetworkFile(target, asset.digestPrefix, useMarkerCache = false)) {
          "Installed Stockfish NNUE asset ${asset.fileName} failed its content check."
        }
        writeVerificationMarker(target, asset.digestPrefix)
        return target
      } finally {
        if (temp.exists()) {
          temp.delete()
        }
      }
    }

    private fun verificationMarkerFile(file: File): File =
      File(file.parentFile, "${file.name}.verified")

    private fun expectedMarkerContent(file: File, digestPrefix: String): String =
      "$digestPrefix:${file.length()}:${file.lastModified()}"

    private fun writeVerificationMarker(file: File, digestPrefix: String) {
      runCatching {
        verificationMarkerFile(file).writeText(expectedMarkerContent(file, digestPrefix))
      }
    }

    private fun isCanonicalNetworkFile(
      file: File,
      digestPrefix: String,
      useMarkerCache: Boolean = true,
    ): Boolean {
      if (!file.isFile) {
        return false
      }
      if (useMarkerCache) {
        val marker = verificationMarkerFile(file)
        if (marker.isFile) {
          val stored = runCatching { marker.readText().trim() }.getOrNull()
          if (stored == expectedMarkerContent(file, digestPrefix)) {
            return true
          }
        }
      }
      val valid = runCatching { sha256(file).startsWith(digestPrefix) }.getOrDefault(false)
      if (valid && useMarkerCache) {
        writeVerificationMarker(file, digestPrefix)
      }
      return valid
    }

    private fun sha256(file: File): String {
      val digest = MessageDigest.getInstance("SHA-256")
      file.inputStream().buffered().use { input ->
        val buffer = ByteArray(262_144)
        while (true) {
          val count = input.read(buffer)
          if (count < 0) {
            break
          }
          digest.update(buffer, 0, count)
        }
      }
      return digest.digest().joinToString("") { byte -> "%02x".format(byte) }
    }

    @Synchronized
    fun ensureNativeLibraryLoaded() {
      if (!nativeLibraryLoaded) {
        val useDotProd = runCatching {
          System.loadLibrary("stockfish_caps")
          nativeHasNeonDotProd()
        }.getOrDefault(false)
        if (useDotProd) {
          try {
            System.loadLibrary("stockfish_dotprod")
            nativeLibraryLoaded = true
            return
          } catch (_: UnsatisfiedLinkError) {
            // Fall through to baseline arm64-v8a / x86_64 library.
          }
        }
        System.loadLibrary("stockfish")
        nativeLibraryLoaded = true
      }
    }
  }
}

class NativeStockfishEnginePackage : ReactPackage {
  override fun createNativeModules(
    reactContext: ReactApplicationContext,
  ): List<NativeModule> = listOf(NativeStockfishEngineModule(reactContext))

  override fun createViewManagers(
    reactContext: ReactApplicationContext,
  ): List<ViewManager<*, *>> = emptyList()
}
