import { useEffect, useRef, useState } from 'react';
import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';

export function useEyeControl(virtualKeysRef, onActionTrigger, onLogEvent) {
  const videoRef = useRef(null);
  const [eyeEnabled, setEyeEnabled] = useState(false);
  const [eyeStatus, setEyeStatus] = useState('Камера выкл.');

  // Калибровка нуля взгляда (на случай если камера стоит чуть выше/ниже уровня глаз)
  const neutralLookRef = useRef({ x: 0, y: 0 });
  const latestLookRef = useRef({ x: 0, y: 0 });

  // Таймеры для распознавания намеренного зажмуривания (защита от обычного моргания)
  const blinkStartRef = useRef(0);
  const lastActionRef = useRef(0);

  const calibrateCenter = () => {
    neutralLookRef.current = { ...latestLookRef.current };
    setEyeStatus('🎯 Центр взгляда откалиброван!');
  };

  useEffect(() => {
    if (!eyeEnabled) {
      ['KeyW', 'KeyS', 'KeyA', 'KeyD'].forEach((k) => {
        virtualKeysRef.current[k] = false;
      });
      setEyeStatus('Камера выкл.');
      return;
    }

    let active = true;
    let landmarker = null;
    let stream = null;
    let rafId = null;

    const startTracking = async () => {
      try {
        setEyeStatus('⏳ Загрузка нейросети глаз...');
                const vision = await FilesetResolver.forVisionTasks(
          'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm'
        );
        landmarker = await FaceLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath:
              'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
            delegate: 'GPU'
          },
          outputFaceBlendshapes: true,
          runningMode: 'VIDEO',
          numFaces: 1
        });


        stream = await navigator.mediaDevices.getUserMedia({
          video: { width: 320, height: 240, facingMode: 'user' }
        });
        if (!active || !videoRef.current) return;
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        setEyeStatus('👁️ Взгляд активен (зрачки = ход, зажмуриться = E)');

        let firstFrame = true;

        const detectLoop = () => {
          if (!active || !videoRef.current || videoRef.current.readyState < 2) {
            rafId = requestAnimationFrame(detectLoop);
            return;
          }

          const res = landmarker.detectForVideo(videoRef.current, performance.now());
          const categories = res.faceBlendshapes?.[0]?.categories;

          if (categories && categories.length > 0) {
            // Превращаем массив объектов в удобный словарь (аналог dict в Python)
            const bs = {};
            for (const item of categories) {
              bs[item.categoryName] = item.score;
            }

            // 1. Вектор взгляда по вертикали: вверх (+) / вниз (-)
            const lookUp = ((bs.eyeLookUpLeft || 0) + (bs.eyeLookUpRight || 0)) / 2;
            const lookDown = ((bs.eyeLookDownLeft || 0) + (bs.eyeLookDownRight || 0)) / 2;
            const rawY = lookUp - lookDown;

            // 2. Вектор взгляда по горизонтали (учитываем зеркальность веб-камеры)
            // Когда смотрим влево по экрану: правый глаз смотрит к носу (In), левый к виску (Out)
            const lookLeft = ((bs.eyeLookInRight || 0) + (bs.eyeLookOutLeft || 0)) / 2;
            const lookRight = ((bs.eyeLookInLeft || 0) + (bs.eyeLookOutRight || 0)) / 2;
            const rawX = lookLeft - lookRight;

            latestLookRef.current = { x: rawX, y: rawY };
            if (firstFrame) {
              neutralLookRef.current = { x: rawX, y: rawY };
              firstFrame = false;
            }

            const dx = rawX - neutralLookRef.current.x;
            const dy = rawY - neutralLookRef.current.y;

            // Пороги чувствительности для зрачков (подбираются под расстояние до монитора)
            const deadZoneX = 0.22;
            const deadZoneY = 0.18;

            virtualKeysRef.current['KeyA'] = dx > deadZoneX;
            virtualKeysRef.current['KeyD'] = dx < -deadZoneX;
            virtualKeysRef.current['KeyW'] = dy > deadZoneY;
            virtualKeysRef.current['KeyS'] = dy < -deadZoneY;

            // 3. Действие (E) по долгому зажмуриванию обоих глаз (> 400 мс)
            const blinkL = bs.eyeBlinkLeft || 0;
            const blinkR = bs.eyeBlinkRight || 0;
            const now = performance.now();

            if (blinkL > 0.65 && blinkR > 0.65) {
              if (blinkStartRef.current === 0) {
                blinkStartRef.current = now;
              } else if (now - blinkStartRef.current > 400 && now - lastActionRef.current > 1500) {
                lastActionRef.current = now;
                blinkStartRef.current = 0;
                onActionTrigger();
                onLogEvent?.();
                setEyeStatus('😑 Жест глазами: Взять / Положить (E)');
              }
            } else {
              blinkStartRef.current = 0;
            }
          } else {
            ['KeyW', 'KeyS', 'KeyA', 'KeyD'].forEach((k) => {
              virtualKeysRef.current[k] = false;
            });
            setEyeStatus('⚠️ Глаза не видны (включи подсветку)');
          }

          rafId = requestAnimationFrame(detectLoop);
        };
        detectLoop();
      } catch (err) {
        setEyeStatus(`❌ Ошибка камеры: ${err.message}`);
      }
    };

    startTracking();

    return () => {
      active = false;
      if (rafId) cancelAnimationFrame(rafId);
      if (stream) stream.getTracks().forEach((t) => t.stop());
      if (landmarker) landmarker.close();
    };
  }, [eyeEnabled]);

  return { videoRef, eyeEnabled, setEyeEnabled, eyeStatus, calibrateCenter };
}
