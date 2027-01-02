// Sakuga Toggle: a switch whose flip is a drawn animation, and every drawing in it is code.
// Turn it on and the knob smears across with a torn tail, slams into the end and throws up a splash crown, and the track floods,
// sloshes and settles with a glint. Turn it off and it smears home while the water drains out behind it.
// There are no images: the poses below are coordinates, keyed at a few frames the way an animator would, and the code draws the rest.
//
// One file, no dependencies. Load it with a script tag and use <sakuga-toggle label="Notifications"></sakuga-toggle>.
// Read el.checked. It fires change when someone flips it. With a name, it is sent with its form like a checkbox.
(() => {
function component(fx) {
const { clamp, lerp, TAU } = fx;
const FPS = 30, FW = 300, FH = 325;                 // drawings a second, and the size of the paper. The switch is centred at (150, 231.2) on it.
const ON_END = 48, OFF_END = 19, ON_HIT = 12.5, OFF_HIT = 8.5;   // how many drawings each way, and the one where the knob lands
const mid = (n, a, b) => clamp((n - a) / (b - a));  // how far n is from a to b, 0 to 1
const soft = (t) => t * t * (3 - 2 * t);
const dice = (s) => { const v = Math.sin(s * 127.1 + 11.7) * 43758.5453; return v - Math.floor(v); };   // the same number for the same s, 0 to 1

// ───────── the poses ─────────
// Each row is [frame, x, y, x, y, ...]. The same point is in the same place in every row, so code can draw the frames between them.
const pose = (rows) => rows.map(([f, ...p]) => [f, p]);

// The torn smear: over the head of the knob, along the bottom, then up the tail, tip by tip.
const SMEAR = pose([
  [6, 170,195.5, 188,195, 218,204, 233,230, 216,259, 178,270, 145,267, 108,260.5, 146,260, 86,248.5, 110.5,241, 69,230, 128.5,219.5, 98,212, 168,205, 125,203],
  [7, 158,196, 198,191.5, 229,202, 243,228, 228,259, 196,271, 160,267, 121.7,259.7, 155,258.3, 93.7,247, 117,240.3, 75,231, 131.7,219.7, 102.3,214, 173.7,203.4, 140,202],
  [8, 149,197, 203,191, 232,202, 244,230, 231,260, 204.6,271, 165,268, 122.3,261, 162.6,259.7, 105,249, 128.3,241.7, 85.4,235, 142.3,220, 109.7,215, 179,204, 129,203],
  [9, 172,198, 205,192, 233,202, 246,232, 232,261, 205,272.5, 175,270.5, 142,266, 173.7,264, 126,253.5, 142.7,246.5, 109.7,238, 156,223, 122,215.5, 186,203.5, 150,201.5],
  [10, 170,195.5, 205,191, 232,201, 245.5,231, 232,262, 204.6,274, 175,272, 144.6,268.8, 179,265, 129,253.7, 147.4,248, 110.3,238, 162.3,223, 121,214.6, 181,202.5, 152.6,198.5],
  [11, 176,197, 204.6,190.5, 234,201, 247,232, 234,262, 205,275, 182,271, 156,268.5, 171,264, 131,257, 156.6,253, 120,238, 161.7,226, 130,216, 173.7,205.5, 154,199],
  [12, 178,199.5, 206,188.5, 236,200, 248.5,231, 237,262, 206,275, 184,269, 176,263.5, 170,259, 165,253, 157,245, 150,237, 148,227, 153,220.5, 166,214.5, 173,207],
]);
const TEETH = new Set([7, 8, 9, 11, 13, 14, 15, 0]);          // the points that are sharp, not round
const SMEAR_SHADE = pose([                                    // where the light stops on it, left to right
  [6, 108,245, 132,243.5, 160,247, 187,248, 207,243, 222,233, 232,219],
  [7, 114,243, 141,241, 165,244, 198,251, 219.4,245, 233.7,235, 242,222],
  [8, 125,244.6, 150.3,240, 173,245, 196,250.6, 218.9,245, 233,232, 244,216],
  [9, 141,245, 162.3,245.4, 182.3,251, 205,254, 225,245.7, 236.6,236, 245,219],
  [10, 146,246.6, 164.6,249, 184.6,255.7, 204.6,257.4, 224.6,249.4, 236,238, 244,219],
  [11, 148,247, 162.3,250, 176.6,258.3, 193.7,261, 216.6,253, 231,241, 241,219],
  [12, 164,251, 178,258, 190,261, 206,259, 222,249, 235,234, 242,215],
]);
const TORN = [101,189.7, 126,194, 144.6,204, 130.3,208.3, 140,210, 157.4,217.4, 161,224, 153,229.7, 160,230.6, 158.9,237, 134.6,251, 146,251.7, 121.7,267, 100.3,272, 68,260, 55,230.6, 68,202];
const TORN_TEETH = new Set([2, 3, 7, 10, 11]);
const STREAK_A = pose([[6, 78,197.5, 125,193.5, 168,197], [7, 81,199, 115,196, 155,196.5], [8, 89,201, 123,197.5, 158,199], [9, 109,204.6, 140,200.5, 176,200.5], [11, 104,203.4, 128,199, 162,202], [12, 111,208, 143,202.5, 171,208.5]]);
const STREAK_B = pose([[6, 52,225, 75,220.5, 96,224], [7, 45,222, 70,221, 97,222], [8, 53,224, 78,221, 106,223.4], [9, 78,227.4, 100,222, 122,220.9], [11, 89,226, 103,222.5, 121,220.6], [12, 84,228.5, 102,223.5, 118,221.5]]);

// The crown: up the underside from the knob, round the drip, then finger by finger along the top and back down to the knob.
const CROWN = pose([
  [15, 161,226, 155,218, 152,208, 146,200, 141,192, 134,190.5, 129,192.5, 126,194, 125,192, 126.5,190, 128,188, 129,186.5, 128,185, 125,184, 121,183, 121.5,181, 123,179.5, 125,178.5, 127,178, 129,179, 131,180, 133,179.5, 134.3,177, 132,171.5, 129,167, 131,163, 137,165, 143,173, 151,180, 158,182, 164,180, 166.5,176, 170.5,174, 174,177, 173.5,179.5, 178,179.5, 184,174, 188.5,164, 190,155, 195,151, 199,155, 196,167, 197,176, 201,184],
  [16, 158,243, 149,219, 145,207, 135,199.5, 120,197, 110,199, 106,204, 106,208, 101,211.5, 97.5,208, 98.5,204, 94,202, 89,204.5, 84.5,205, 83,202, 86,199, 96,194, 107,186, 113.5,176, 112,166, 101,163, 106,158, 120,166, 131,163, 127,157, 130,152.5, 136,156.5, 143,165, 150,171, 157,173, 164,168, 167,157, 172,147, 177,153, 175,166, 181,176, 188,176, 201,164, 207,152, 213,146.5, 216,151, 209,159, 203.5,174, 203,184],
  [18, 158,243, 151,213, 147.5,200, 136,189.5, 120,185, 107,186, 101,192, 100.5,199, 93,204, 87.5,199, 90,191, 86,184, 79,180, 70,180, 65,176, 70,171.5, 84,174.5, 101,170, 113,160, 113,150, 106.5,144, 111,141.5, 118.5,145, 119.5,138, 112.5,130, 115,125, 122,127.5, 130,138, 141,149, 152,154, 163,149, 168,136, 173,123.5, 177,132, 176.5,148, 181,160, 189,163.5, 204,154, 213,138, 221,130, 225.5,136, 213,149, 204,170, 206,184],
  [21, 159,240, 155,219, 151,206, 139,191, 122,183, 100,182.5, 91.5,190, 92.5,198, 84,204, 75.5,198, 78.5,189, 73,181, 65,177, 57,177, 53,172, 58,167.5, 73,168.5, 91,164, 104,151, 103.5,142, 99.5,137, 106,135.5, 117,139.5, 120.5,131, 111.5,119, 114.5,111, 121,115, 127,128, 140,139, 151,143, 159.5,138, 162,131.5, 167,129.5, 172,134, 172,147, 178,156.5, 189,157, 201,147, 206,134.5, 213,129, 217,134, 207,146, 202.5,162, 206,184],
  [23, 164,227, 159,217, 151,206, 138,194, 122,186, 100,185, 91,191, 91,198, 82,204, 75,198, 78,190, 73,185, 66,182, 58,183, 54.5,178, 60,173, 76,175.5, 91,172, 100,163, 98,155, 91.5,150.5, 97,147.3, 112,152.5, 137,163, 133.5,158, 134.5,154.5, 140,157, 145,164, 152,170, 159,172, 166,168.5, 168,165, 171.5,163.5, 175,166, 178,167.5, 183,165.5, 188,158, 191,153, 194,150, 197.5,148.5, 200,152, 198,160, 197,170, 204,185],
  [25, 166,226, 158,221, 149,212, 133,203, 113,199, 100,202, 95,207, 94,210, 87.5,214, 84,210, 84.5,206, 80,206, 76,208, 73,208.5, 71,205, 75,202, 87,198, 95,194, 97,189, 95,185, 93,182.5, 98,183, 112,187.5, 118,185, 116,181.5, 120,179, 127,181, 135,185.5, 140,187.5, 144,186.5, 146,183, 145.5,179, 149,176, 153.5,179, 156,187, 161,192.5, 166,194, 169,192, 171,190, 173,190, 175,192, 176,194, 178,197, 180,202],
]);
const FINGERS = [[12, 13, 14, 15, 16], [19, 20, 21], [24, 25, 26], [31, 32, 33], [38, 39, 40]];
const CROWN_SHADE = pose([
  [15, 136,190, 137,187.5, 139,186.5, 141,186, 143,186, 145,186, 147,186.5, 149,187, 152,188.5, 158,191.5, 166,198, 166,194, 170,194.5, 174,194, 176,193, 180,192, 184,189, 188,183.5, 191,186, 196,192, 172,232, 161,226, 155,216, 152,208, 147,200.5, 146,199, 144,195, 140,191],
  [16, 107,200, 111,193, 120,187.5, 119.5,185.5, 124,184, 127,183, 125,178.5, 130,175.5, 138,176.5, 147,181, 156,187, 154.5,181, 159,180, 163,181, 166,178, 171,185, 174,191, 177,190, 181,193, 188,197, 168,234, 160,228, 151,211, 147,203, 140,195, 143,200.5, 132,198.5, 118,197],
  [18, 102,187, 107,179, 119,173, 118,171.5, 123,169.5, 126,166, 124,159, 130,156, 138,157, 147,161, 157.5,169, 158,164, 163,163, 171,169, 183,187, 184,179.5, 189,182, 194,183, 197,186, 200,192, 168,232, 163,214, 158,204, 152,190, 140,180, 145,187, 134,186.5, 118,184.5],
  [21, 95,186, 100,178.5, 110,171.5, 107,167, 113,166, 117,162.5, 117,155, 124,151, 134,152, 143,157, 151,164, 151.5,158, 158,156.5, 166,163, 177,177.5, 178,171, 187,174, 197,167, 199,177, 202,186, 166,232, 158,222, 157,208, 151,191, 136,177, 140,184, 128,184.5, 110,181.5],
  [23, 94,187, 99,181, 109,177.5, 104,175.5, 111,173.5, 113,171, 111,168, 117,165, 126,166.5, 138,172, 161,183, 160,178, 168,180, 174,180, 178,181, 181,179, 184,178, 187,175, 189,180, 193,190, 170,228, 163,221, 158.5,211, 153,195, 134,181, 138,187, 125,186.5, 107,184],
  [25, 101,199, 105,196.5, 111,194, 110,192.5, 117,191.5, 121,192, 124,190.5, 128,191, 133,192, 139,193, 147,194.5, 149,196, 153,197, 157,198.5, 161,200, 165,201, 168,202, 171,202, 174,204, 178,208, 172,224, 163,221, 156,214, 148,208, 136,200.5, 138,204, 127,201, 112,199],
]);
const CROWN_CUTS = new Set([3, 5, 10, 14, 17, 22, 24]);

// The wave inside the track: from the floor on the left, round its curl, along the top and into the knob.
const WAVE = pose([
  [12, 128,277, 135,274, 141,271, 144,267, 142,264, 146,260, 134,255, 120,254, 109,255.5, 99,258, 106,253, 113,250.5, 108,247, 97,244.5, 84,245.5, 98,240.5, 118,237.5, 138,241, 150,246, 158,250, 163,253, 165,254, 168,255, 172,258, 178,262, 186,268],
  [13, 82,275, 96,270, 112,269.5, 128,270, 137,269, 142.5,263, 138,256.5, 129,253.5, 124,253, 120.5,249, 123,245, 130,244, 138,247, 144,250, 148,253, 152,255.5, 156.5,255, 158,249, 154,241, 149,237, 145.5,233, 146,229.5, 150,229.5, 154,235, 160,240, 168,244],
  [14, 121,277, 124,267, 116,260, 107,262, 104.5,258.5, 112.5,253, 107,246, 97,246, 88,250, 82,244.5, 86,237.5, 97,234, 109,234.5, 124,239, 131,243.5, 138,246, 146.5,243, 147.5,235, 143,228, 135,222.5, 131,217, 133,212, 140,212, 147,217.5, 152,228, 166,238],
  [15, 80,272, 85,267, 93,266, 98,261.5, 96,258, 100,254, 95,246, 83,243.5, 75,247.5, 69,243, 71,237.5, 83,234, 97,235.5, 113,239.5, 121,246.5, 130,250, 139,247.5, 143.5,238, 139,229, 131,225, 127,222, 128,218, 134,217, 142,224, 154,228.5, 166,236],
  [16, 79,272, 84,266.5, 91,266, 96.5,261, 94,257, 99,254, 94,245.5, 82,242.5, 75,246.5, 68.5,243.5, 70,237, 83,233, 98,235, 114,240, 122,247, 131,250, 140,246, 143.5,237, 139,228.5, 133,226, 130,226, 128,222, 133,219, 141,222, 147,224.5, 166,234],
  [18, 75,270, 83,265, 90,265, 96,262, 94.5,257, 99.5,254, 94,245.5, 82,242.5, 74,245.5, 68,243, 70,236, 83,231.5, 98,234, 113,239.5, 122,247, 131,251, 142,247, 147.5,238, 143,227, 135,223, 130,222.5, 126.5,218, 132,213.5, 140,215.5, 149,217.5, 166,232],
  [21, 70,270, 78,263, 86,261, 94,264, 101,260, 102.5,252.5, 95,246, 84,245.5, 75,251, 71,253, 74,246.5, 84,239, 97,237, 111,241.5, 121,251, 130,257.5, 142,256.5, 150,249, 149,238, 141,230, 133,229, 129.5,225, 134,221.5, 146,223.5, 157,228, 166,235],
  [23, 72,270, 84,265, 92,265, 98,262, 100,258, 97,253.5, 90,251.5, 82,253, 74,257.5, 67,256.5, 69,250, 81,243, 96,241.5, 111,245.5, 123,250.5, 130,255.5, 137,257.5, 141,253, 143,245, 140,239, 136,237, 133.5,234, 138,231.5, 148,234, 157,237, 168,244],
  [25, 47,247, 51,247, 55,247.2, 59,248, 63,248, 66.5,246, 70,243.5, 73,241.5, 76,240, 79,239, 82,238.3, 87,238.5, 93,241, 100,248, 107,252.5, 113,253.5, 120,251.5, 125,248.5, 129,245, 133,242, 137,240.3, 141,239.7, 146,240.5, 153,245.5, 161,251.5, 172,253],
]);
const CURL_SHADE = pose([[13, 140,257, 143,259, 146,262, 145,265, 143,264, 142,261], [14, 102,246, 112,245, 125,252, 118,254.5, 113,254, 111,249], [15, 96,245.5, 105,246.5, 112,254, 106,258, 101.5,256, 99.5,250], [18, 95,244.5, 104,246, 111,252, 104,259, 99.5,256.5, 98.5,249], [21, 97,246, 106,249, 114,258, 108,261.5, 103.5,257, 102.5,251], [23, 96,252, 104,252, 115,258, 107,262, 101,262, 99,256]]);
const FLOOR_SHADE = pose([[13, 100,277, 104,272, 112,271, 116,272, 125,272, 138,273, 158,271, 166,266, 190,278], [14, 121,278, 124,268, 122,262, 113,259.5, 119,256, 128,256, 138,260, 158,268, 190,278], [15, 97,278, 100,268, 111,266, 107,260, 114,258, 122,258.5, 130,262, 158,268, 172,278], [18, 92,278, 96,268, 109,265, 105,260, 113,257, 121,257, 129,261, 157,268, 172,278], [21, 94,278, 98,268, 111,268, 109,263, 117,262, 125,264, 140,266, 165,270, 172,278], [23, 97,278, 102,267, 112,266, 110,262, 118,262, 130,267, 140,268, 160,266, 182,278]]);
const KNOB_SHADE = pose([[13, 163,266, 168,264, 175,267, 180,270, 184,273, 190,278, 175,278, 165,273], [14, 134,251, 145,251, 156,254, 163,262, 175,264, 186,276, 158,268, 143,259], [15, 130,259, 141,256.5, 148,251, 155,249.5, 163,253, 182,276, 163,266, 146,262], [18, 131,259, 142,256, 150,247, 157,242, 164,247, 184,276, 165,265, 148,261.5], [21, 139,263, 148,261, 153,256, 156,248, 163,248, 186,276, 165,264, 152,263.5], [23, 143,262, 149,256, 151,249, 149,244, 158,245, 188,276, 168,262, 152,261]]);

// The drops: [born at frame, from x, y, highest at frame, x, y, drift, fall, radius, gone by frame, how stretched].
const DROPS = [
  [13.6, 128,196, 20.6, 34,127, -0.9, 1.3, 9.6, 30, 1.3],
  [12.8, 148,184, 18.4, 91,108, -2, 1.35, 7.4, 21, 1.1],
  [15.2, 200,150, 18.6, 203,95, -4.4, 1.3, 9, 30, 1.4],
  [13.8, 200,180, 19.4, 251,109, -5.4, 2, 7.2, 26.6, 1.1],
  [16.6, 212,172, 20.4, 231,157, 0.5, 1.2, 5.6, 23.6, 0.8],
  [15.8, 171,146, 19.6, 168,112, -5, 1.6, 4.8, 29, 0.15],
  [16, 74,184, 21, 30,162, 0.4, 1, 4.8, 28, 0.15],
  [16, 104,170, 20.6, 81,138, 2.4, 1.5, 6, 29.6, 0.12],
  [12.6, 158,235, 15.4, 98,206, -0.8, 1.2, 5.6, 17.4, 0.3],
  [19.6, 84,205, 19.7, 84,206, 1.4, 0.95, 5, 26.2, 0],
  [26, 104,208, 26.4, 103,206, -0.6, 1.9, 5, 30.4, 0.1],
  [27.4, 112,236, 31, 122,206, 0.6, 1.25, 4.6, 36.4, 0],
  [28.4, 128,238, 31.2, 106,214, -0.4, 1.3, 2.7, 35.4, 0],
];
const OFF_DROPS = [
  [8.6, 60,186, 11.6, 38,150, -0.7, 1.7, 5.6, 16.8, 0.9],
  [8.8, 90,180, 12, 97,143, 0.3, 1.9, 4.6, 17, 0.5],
  [9, 140,232, 11.6, 158,206, 0.8, 1.6, 4, 16, 0.2],
];

// カチッ! in cut paper
const WORD = [
  [107.8,45.9, 123,40.3, 115.9,57.1, 135.5,50.3, 135.5,55.3, 124,92.8, 111.9,98.4, 121.5,67.1, 110.3,72.1, 98.4,104, 89,110.3, 95.9,79, 82.8,86.8, 80.6,73.8, 101.8,62.8],
  [144.6,49.6, 177.5,27.1, 182.8,38.4, 171.5,45, 169.6,54.6, 183.4,50.5, 182.5,61.5, 166.3,68, 159,90.3, 150.3,93.8, 154,72.1, 139,79, 138.4,67.8, 157.5,59, 159.3,51.5, 148.6,58.4],
  [186.2,54, 192.3,51.2, 193.2,65.4, 188.8,67.3], [197.6,49, 203.8,46.6, 203.6,62, 198.9,63.9], [213,44.4, 221.8,49.6, 201.8,77.8, 196.5,76.3],
  [241.5,20.3, 250.5,21.4, 258.8,24.4, 236.3,60.9, 226.1,59.3],
];
const RAYS = [[44,63, 78,100, 4.4], [40,80, 64,98, 3.4], [278,45, 244,89, 3.6], [285,57, 257,86, 2.8]];
const WEDGES = [[258,206, 274,180, 285,191], [262,219, 292,206, 294.5,220], [262,232, 291,237, 285,251]];
const ARCS = [[196,177, 222,174, 242,193, 1.5, 31, 35], [207,170, 230,170, 243.5,187, 1.4, 31, 37], [222,164.5, 239,167, 247.5,181, 1.3, 31.5, 36], [239,274, 251,268, 257,255, 1.5, 31, 36], [253,274, 259,268, 261.5,260, 1.3, 31.5, 37]];
const table = (f, rows) => { if (f <= rows[0][0]) return rows[0][1]; for (let i = 1; i < rows.length; i++) if (f <= rows[i][0]) return lerp(rows[i - 1][1], rows[i][1], mid(f, rows[i - 1][0], rows[i][0])); return rows[rows.length - 1][1]; };

// ───────── from poses to lines ─────────
// the pose at frame f: a smooth curve through the keyed ones, so a finger that was rising keeps rising
function key(rows, f) {
  const n = rows.length - 1; if (f <= rows[0][0]) return rows[0][1]; if (f >= rows[n][0]) return rows[n][1];
  let i = 0; while (f > rows[i + 1][0]) i++;
  const [fa, a] = rows[i], [fb, b] = rows[i + 1], h = fb - fa, u = (f - fa) / h, p = rows[i - 1], q = rows[i + 2];
  const h1 = 2 * u ** 3 - 3 * u * u + 1, h2 = u ** 3 - 2 * u * u + u, h3 = 1 - h1, h4 = u ** 3 - u * u;
  return a.map((v, j) => h1 * v + h3 * b[j] + h2 * (p ? (b[j] - p[1][j]) / (fb - p[0]) * h : b[j] - v) + h4 * (q ? (q[1][j] - v) / (q[0] - fa) * h : b[j] - v));
}
// a rounded line through the points, sharp at the ones in `cut`: a list of [x, y, how far along the pose]
function trace(p, cut, closed = true) {
  const n = p.length / 2, at = (i) => { i = closed ? (i + n) % n : clamp(i, 0, n - 1); return [p[i * 2], p[i * 2 + 1]]; }, res = [];
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = at(i), b = at(i + 1), sharpA = cut?.has(i) || (!closed && !i), sharpB = cut?.has((i + 1) % n) || (!closed && i === n - 2);
    const z = sharpA ? [2 * a[0] - b[0], 2 * a[1] - b[1]] : at(i - 1), c = sharpB ? [2 * b[0] - a[0], 2 * b[1] - a[1]] : at(i + 2);
    const len = (u, v) => Math.max(0.05, Math.hypot(u[0] - v[0], u[1] - v[1])), d1 = len(z, a), d2 = len(a, b), d3 = len(b, c), s1 = Math.sqrt(d1), s2 = Math.sqrt(d2), s3 = Math.sqrt(d3);
    const c1 = [0, 1].map((k) => (d1 * b[k] - d2 * z[k] + (2 * d1 + 3 * s1 * s2 + d2) * a[k]) / (3 * s1 * (s1 + s2)));
    const c2 = [0, 1].map((k) => (d3 * a[k] - d2 * c[k] + (2 * d3 + 3 * s3 * s2 + d2) * b[k]) / (3 * s3 * (s3 + s2)));
    for (let j = 0, m = clamp(Math.ceil(d2 / 2.6), 2, 12); j < m; j++) { const t = j / m, r = 1 - t; res.push([0, 1].map((k) => r * r * r * a[k] + 3 * r * r * t * c1[k] + 3 * r * t * t * c2[k] + t * t * t * b[k]).concat(i + t)); }
  }
  if (!closed) res.push([...at(n - 1), n - 1]);
  return res;
}
const path = (pts) => { const p = new Path2D(); pts.forEach(([x, y], i) => p[i ? 'lineTo' : 'moveTo'](x, y)); p.closePath(); return p; };
const flat = (p) => { const o = new Path2D(); for (let i = 0; i < p.length; i += 2) o[i ? 'lineTo' : 'moveTo'](p[i], p[i + 1]); o.closePath(); return o; };
// ink round a shape: heavier where it faces down, lighter where the light hits it, and lifting off the paper where `press` says so
function ink(g, pts, w, col, press, seed = 0) {
  let area = 0; for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; area += a[0] * b[1] - b[0] * a[1]; }
  const turn = area > 0 ? 1 : -1; let lw = -1, run = 0; g.strokeStyle = col; g.lineCap = g.lineJoin = 'round';
  for (let i = 0; i <= pts.length; i++) {
    const a = pts[i % pts.length], b = pts[(i + 1) % pts.length], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1; run += l;
    const down = turn * (dy * 0.35 - dx * 0.94) / l, q = i === pts.length ? -2 : Math.round(w * (0.94 + 0.24 * down + 0.14 * Math.sin(run * 0.09 + seed)) * (press ? press(a[2]) : 1) * 4) / 4;
    if (q !== lw) { if (lw > 0) { g.lineTo(a[0], a[1]); g.stroke(); } lw = q; if (q > 0) { g.beginPath(); g.lineWidth = q; g.moveTo(a[0], a[1]); } } else if (q > 0) g.lineTo(a[0], a[1]);
  }
}
// one stroke of the pen from a to b, bending through m, thin at both ends (or blunt at the start)
function stroke(g, ax, ay, mx, my, bx, by, w, col, blunt = false) {
  const N = 14, L = [], R = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N, r = 1 - t, x = r * r * ax + 2 * r * t * mx + t * t * bx, y = r * r * ay + 2 * r * t * my + t * t * by, tx = r * (mx - ax) + t * (bx - mx), ty = r * (my - ay) + t * (by - my), l = Math.hypot(tx, ty) || 1;
    const h = w / 2 * (blunt ? Math.min(1, t * 9 + 0.35) * (1 - t) ** 0.8 : Math.sin(Math.PI * t) ** 0.75); L.push([x - ty / l * h, y + tx / l * h]); R.unshift([x + ty / l * h, y - tx / l * h]);
  }
  g.fillStyle = col; g.fill(path([...L, ...R]));
}

// ───────── the pieces ─────────
const box = (inset) => { const p = new Path2D(); p.roundRect(43.5 + inset, 180 + inset, 213 - inset * 2, 101.5 - inset * 2, 51 - inset); return p; };
const HOUSE = box(3.4), INSIDE = box(5);

function knob(g, C, x, y, rx, ry, lw, shine = 0, lean = 0) {
  const e = new Path2D(); e.ellipse(x, y, rx, ry, 0, 0, TAU);
  g.fillStyle = C.soft; g.fill(e); g.save(); g.clip(e); g.fillStyle = C.card; g.beginPath(); g.ellipse(x - rx * 0.42, y - ry * 0.51, rx * 1.22, ry * 1.22, 0, 0, TAU); g.fill(); g.restore();
  if (shine > 0.02) glare(g, C, x - rx * 0.27, y - ry * 0.45, shine, -0.66 + lean);
  g.strokeStyle = C.ink; g.lineWidth = lw; g.stroke(e);
}
function glare(g, C, x, y, s, rot) {
  g.save(); g.translate(x, y); g.rotate(rot); g.fillStyle = C.soft; g.beginPath(); g.ellipse(0, 0, 13.5 * s, 5.8 * s, 0, 0, TAU); g.fill();
  g.fillStyle = C.card; g.beginPath(); g.ellipse(-3.5 * s, -0.4 * s, 4.6 * s, 2.7 * s, 0, 0, TAU); g.fill(); g.restore();
}
function smear(g, C, m, flip) {
  g.save(); if (flip) { g.translate(305.5, 0); g.scale(-1, 1); }
  if (m < 5.5) {
    const s = trace(TORN, TORN_TEETH), p = path(s); g.fillStyle = C.card; g.fill(p);
    g.save(); g.clip(p); g.fillStyle = C.soft; g.fill(path(trace([58,254, 72,259, 88,259, 112,251, 134,240, 160,226, 175,240, 150,285, 60,285], new Set([0, 5, 6, 7, 8])))); g.restore();
    ink(g, s, 3, C.ink);
    stroke(g, 132,205.6, 141,205, 150,206, 1.6, C.card);
  } else {
    const s = trace(key(SMEAR, m), m > 11.5 ? null : TEETH), p = path(s), h = key(SMEAR_SHADE, m);
    for (const [row, w] of [[STREAK_A, 3.4], [STREAK_B, 3.2]]) { const q = key(row, m); stroke(g, ...q, w, C.card); stroke(g, lerp(q[0], q[4], 0.16), q[1] + 1.2, q[2] + 4, q[3] + 2.4, q[4] - 2, q[5] + 1.4, w * 0.62, C.line); }
    g.fillStyle = C.card; g.fill(p); g.save(); g.clip(p);
    g.fillStyle = C.soft; g.fill(path(trace([...h, 262,215, 262,290, h[0] - 30,290, h[0] - 26, h[1] + 9], new Set([0, 6, 7, 8, 9, 10]))));
    stroke(g, h[0] - 16, h[1] + 4.4, h[0] + 4, h[1] + 2, h[0] + 22, h[1] + 6, 3.6, C.card); g.restore();
    ink(g, s, 2.5, C.ink, (i) => (i > 15.55 || i < 0.02 ? 0.55 : 1), m);
    if (m < 9.6) { g.save(); const x = table(m, [[6, 209], [7, 216], [8, 217.5], [9, 221]]), y = table(m, [[6, 207.5], [9, 207.5]]); g.translate(x, y); if (flip) g.scale(-1, 1); glare(g, C, 0, 0, 0.92, flip ? -0.5 : 0.5); g.restore(); }
  }
  g.restore();
}
function speedLines(g, C, m, flip) {
  const s = mid(m, 4.4, 12.6); if (s <= 0 || s >= 1) return;
  g.save(); if (flip) { g.translate(305.5, 0); g.scale(-1, 1); }
  for (const [x, y, len, w, lag] of [[80, 166, 92, 3, 0], [64, 172.6, 80, 2.5, 0.1], [96, 160.5, 56, 1.8, 0.2], [46, 291, 86, 3, 0.02], [66, 297.5, 80, 2.4, 0.12]]) {
    const t = mid(s, lag, 0.86 + lag * 0.6); if (t <= 0 || t >= 1) continue;
    const head = x + len * (0.55 + 0.6 * Math.sqrt(t)), tail = x + len * 0.78 * t * t; stroke(g, tail, y + 0.6, (head + tail) / 2, y - 0.6, head, y - 0.4, w * Math.min(1, 3.2 * (1 - t)), C.mark);
  }
  g.restore();
}

// the crown at frame f, shaken a little for this flip, and k = 1 down to 0 when it has to leave early
const pull = (p, k, x, y) => (k >= 1 ? p : p.map((v, i) => lerp(i % 2 ? y : x, v, k)));
function crownAt(f, seed, k) {
  let p, s;
  p = key(CROWN, f).slice(); s = key(CROWN_SHADE, f).slice();
  if (f > 25) { const t = f - 25; for (let i = 0; i < p.length; i += 2) { const under = 199 + Math.max(0, p[i] - 112) ** 1.6 * 0.045; p[i + 1] = lerp(p[i + 1], Math.min(p[i + 1], under), 0.5 * t) + 9 * t * t; if (i > 24 && i < 86) p[i + 1] = lerp(p[i + 1], under + 9 * t * t, 0.62 * t); } s = pull(s, 1 - t * 0.5, 150, 204 + 9 * t * t); }
  const amp = 5 * mid(f, 15, 18) * (1 - mid(f, 22, 25));
  if (amp) FINGERS.forEach((ids, j) => { const dx = (dice(seed + j * 3) - 0.5) * amp, dy = (dice(seed + j * 3 + 1) - 0.5) * amp * 1.5; for (const i of ids) { p[i * 2] += dx; p[i * 2 + 1] += dy; } });
  return [pull(p, k, 178, 208), pull(s, k, 178, 208)];
}
const crownPress = (f, seed) => { const gaps = [17.4, 29.2, 42].map((c, j) => c + 1.6 * (dice(seed + j + Math.floor(f / 2) * 7) - 0.5)); return (i) => (i < 0.75 ? 0 : i < 5.4 ? 1.45 : i > 43 ? 0 : gaps.some((c) => Math.abs(i - c) < 0.22) ? 0 : 1); };

// the water once it is loose in the track: where its surface is at x, and how far that is through a wave
const swellAt = (f, x) => (x - 82 - 5.4 * (f - 25)) / table(f, [[25, 59], [31, 68], [38, 80]]) * TAU;
function swell(f, x) {
  const lvl = table(f, [[24, 247], [26, 244], [28, 246], [30, 244], [32, 243], [34, 248], [36, 255], [37, 262], [38, 272], [39, 290]]), amp = table(f, [[24, 5.6], [25, 6.4], [27, 7.6], [30, 6.4], [32, 7], [34, 5], [36, 3], [38, 1.2]]);
  const th = swellAt(f, x), tilt = table(f, [[24, 0], [28, 3], [31, -4], [34, 2], [37, 0]]);
  return lvl - amp * (Math.cos(th) - 0.1 * Math.cos(3 * th) - 0.13 * Math.sin(2 * th)) - tilt * (x - 110) / 60;
}
// foam, body and the darker currents under a surface `top(x)`. `turn(x)` is where x is in the wave, so the paint can follow the crests.
function water(g, C, top, turn, f, x0, x1, { foam = 10, body = C.lav, deep = true, line = 2.1 } = {}) {
  const xs = []; for (let x = x0; x <= x1; x += 2) xs.push(x);
  const under = (fn) => { const p = new Path2D(); p.moveTo(x0, 300); xs.forEach((x) => p.lineTo(x, fn(x))); p.lineTo(x1, 300); p.closePath(); return p; };
  const half = Math.PI / (turn(x0 + 1) - turn(x0)), rest = (x) => (top(x) + top(x + half)) / 2, lean = (x, n) => lerp(rest(x), top(x), n);   // the same water, lying flatter the deeper it is
  g.fillStyle = C.card; g.fill(under(top));
  // the foam is thick on the back of a wave and thin in the trough. Its lower edge is a dry brush: each stroke thickens as it goes, then breaks off.
  const saw = (v) => { const t = ((v / TAU) % 1 + 1) % 1; return t < 0.86 ? t / 0.86 : (1 - t) / 0.14; };
  g.fillStyle = body; g.fill(under((x) => { const t = turn(x); return lean(x, 0.86) + foam * (0.52 + 0.22 * Math.cos(t + 0.7) + 0.5 * saw(t + 2.2) ** 2 + 0.16 * saw(t * 3 + 1)); }));
  if (deep) {
    // each current swells fast, then trails off to a point
    const band = (from, long, drop, thick, n, col) => {
      const w0 = Math.floor((turn(x0) - from) / TAU) - 1, w1 = Math.ceil((turn(x1) - from) / TAU);
      for (let w = w0; w <= w1; w++) {
        const a = x0 + (from + w * TAU - turn(x0)) / Math.PI * half, len = long * 2 * half, up = [], lo = [];
        for (let i = 0; i <= 16; i++) { const u = i / 16, x = a + len * u, t = thick * (0.86 + 0.28 * dice(w * 5 + 40)) * Math.sin(Math.PI * u ** 0.8) ** 0.9, y = lean(x, n) + foam + drop + (u - 0.5) * 2.4; up.push([x, y - t * 0.62]); lo.unshift([x, y + t * 0.38]); }
        g.fillStyle = col; g.fill(path([...up, ...lo]));
      }
    };
    const s = clamp((277 - rest((x0 + x1) / 2)) / 32, 0, 1.3);
    band(1.1, 0.86, 11 * s, 11 * s, 0.62, C.deep); band(-1.5, 0.46, 5.5 * s, 7 * s, 0.9, C.deep); band(1.7, 0.5, 6.4 * s, 5 * s, 0.34, C.card);
  }
  // the surface line, pressed harder in the troughs. Behind each crest it is lifted: the crest runs on a little past the water in front of it.
  g.lineCap = g.lineJoin = 'round'; g.strokeStyle = C.line; const wave = (x) => ((turn(x) - 1.35) / TAU % 1 + 1) % 1;
  for (const x of xs) { const u = wave(x); if (u < 0.05) continue; g.lineWidth = line * (1 - 0.28 * Math.cos(turn(x))) * Math.min(1, u * 5, 0.45 + (1 - u) * 5); g.beginPath(); g.moveTo(x, top(x)); g.lineTo(x + 2, top(x + 2)); g.stroke(); if (u > 0.9 && wave(x + 2) < 0.1 && deep) { const y = top(x + 2), q = top(x + 2) - top(x); g.lineWidth = line * 0.6; g.beginPath(); g.moveTo(x + 2, y); g.quadraticCurveTo(x + 5, y + q * 0.7, x + 7.5, y + q * 0.9); g.stroke(); } }
}
const floodTop = (f) => table(f, [[25.5, 292], [26, 262], [27, 236], [28, 202], [29, 160]]);
const drainTop = (f, from) => (f < 1.5 ? from : lerp(from, 296, soft(mid(f, 1.5, 14)) ** 0.9));

// a drop: a round head and a tail that points back to where the splash came from, half full of shade
function drop(g, C, x, y, r, tail, e, seed) {
  if (r < 0.7) return;
  const L = r * (1.12 + 1.5 * e), h = Math.min(1, e), p = new Path2D(), a = [lerp(L, L * 0.74, h), lerp(0.56 * r, 0.4 * r, h)], b = [lerp(0.6 * r, 1.25 * r, h), r * lerp(1, 0.98, h)];
  p.moveTo(L, 0); p.bezierCurveTo(a[0], a[1], b[0], b[1], 0, r); p.arc(0, 0, r, Math.PI / 2, -Math.PI / 2); p.bezierCurveTo(b[0], -b[1], a[0], -a[1], L, 0); p.closePath();
  g.save(); g.translate(x, y); g.rotate(tail); g.scale(lerp(1.16, 1, h), lerp(0.86, 1, h)); g.fillStyle = C.card; g.fill(p);
  // the shade lies level at the bottom of the drop, whichever way the drop is pointing
  const cx = L * 0.2, inn = r > 4 ? 0.7 : 0.8; g.save(); g.translate(cx, 0); g.scale(inn, inn); g.translate(-cx, 0); g.clip(p); g.translate(cx, 0); g.rotate(-tail);
  const w = r * 3.6, m = r * 0.14; g.fillStyle = C.lav; g.fill(path(trace([-w, m + r * 0.3, -r * 0.85, m + r * 0.22, -r * 0.3, m - r * 0.2, r * 0.25, m + r * 0.06, r * 0.85, m - r * 0.16, w, m - r * 0.1, w, w, -w, w], new Set([0, 5, 6, 7])))); g.restore();
  const round = Math.PI * r + 2 * Math.hypot(L, r) * 1.04; g.strokeStyle = C.line; g.lineCap = g.lineJoin = 'round'; g.lineWidth = Math.min(2.2, 1.1 + r * 0.13);
  if (r > 4.4 && dice(seed) > 0.5) { g.setLineDash([round * 0.93, round * 0.07]); g.lineDashOffset = -round * (0.55 + 0.3 * dice(seed + 1)); } g.stroke(p); g.restore();
}
function drops(g, C, list, f, seed, k, ox, oy) {
  list.forEach(([f0, x0, y0, fp, xp, yp, vx, fall, r, fe, e], i) => {
    if (f < f0 || f >= fe) return;
    const j = (n) => dice(seed + i * 7 + n) - 0.5; xp += j(1) * 7; yp += j(2) * 7;
    const s = mid(f, f0, fp), t = Math.max(0, f - fp), x = lerp(x0, xp, 1 - (1 - s) ** 4) + vx * t, y = lerp(y0, yp, 1 - (1 - s) ** 2.1) + fall * t * t;
    const size = r * (1 + j(3) * 0.16) * (0.4 + 0.6 * mid(f, f0, f0 + 3)) * mid(f, fe + 1.4, fp + 1.5) ** 0.6 * mid(f, fe, fe - 2) * k;
    drop(g, C, x, y, size, Math.atan2(oy - y, ox - x), e * (1 - 0.72 * mid(f, fp - 1, fp + 8)), seed + i * 5 + Math.floor(f / 3));
  });
}

function word(g, C, f, k) {
  const s = table(f, [[18, 0], [19, 0.66], [20, 1.08], [21, 0.97], [22, 1.01], [23, 1], [27, 1], [28, 1.03], [29, 0.5], [30, 0.24], [31, 0]]) * k; if (s < 0.05) return;
  const shake = f < 27 ? [0, 0.7, -0.5][Math.floor(f / 2) % 3] : 0;
  g.save(); g.translate(168 + shake, 64 + (f > 27.5 ? 54 * Math.max(0, 1 - s) : 0) - shake); g.scale(s, s); g.rotate(shake * 0.006); g.translate(-168, -64);
  const p = new Path2D(); for (const l of WORD) p.addPath(flat(l)); p.moveTo(234.3, 71.8); p.ellipse(226.8, 71.8, 7.5, 7.2, 0, 0, TAU);
  g.lineJoin = 'round'; g.strokeStyle = C.ink; g.lineWidth = 3.2; g.stroke(p); g.fillStyle = C.acc; g.fill(p); g.restore();
  const r = Math.min(mid(f, 18.6, 20.4), mid(f, 28.9, 27.2)) * k; if (r > 0.05) for (const [x, y, X, Y, w] of RAYS) stroke(g, lerp(X, x, r), lerp(Y, y, r), (x + X) / 2, (y + Y) / 2 - 1, X, Y, w * r, C.mark, true);
}
function wedges(g, C, f, k) {
  const grow = table(f, [[11.4, 0], [12, 0.5], [13, 1.05], [14, 0.98], [15, 1], [26.4, 1]]) * k, go = mid(f, 26.4, 28.9) ** 1.4; if (grow < 0.05 || go >= 1) return;
  g.fillStyle = C.acc;
  WEDGES.forEach(([x, y, ax, ay, bx, by], i) => {
    const s = grow * (1 + 0.035 * [0, 1, -1][(Math.floor(f / 2) + i) % 3]), q = go; ax = lerp(x, ax, s); ay = lerp(y, ay, s); bx = lerp(x, bx, s); by = lerp(y, by, s);
    // it leaves from the inside out: the point runs up to the wide end
    const mx = (ax + bx) / 2, my = (ay + by) / 2, w = 1 - q; x = lerp(x, mx, q); y = lerp(y, my, q); g.fill(flat([x, y, lerp(mx, ax, w), lerp(my, ay, w), lerp(mx, bx, w), lerp(my, by, w)]));
  });
}
function arcs(g, C, f, flip, shift = 0) {
  for (const [ax, ay, mx, my, bx, by, w, a, b] of ARCS) {
    const t = mid(f + shift, a - 0.6, b); if (t <= 0 || t >= 1) continue; const grow = Math.min(1, 0.5 + t * 2.4), thin = 1 - t ** 3, out = 3 * t, X = (x) => (flip ? 300 - x : x) + (flip ? -out : out), up = my < 220 ? -out : out;
    stroke(g, X(lerp(mx, ax, grow)), lerp(my, ay, grow) + up, X(mx), my + up, X(lerp(mx, bx, grow)), lerp(my, by, grow) + up, (w + 1) * thin, C.mark);
  }
}
function glint(g, C, f, k) {
  const s = table(f, [[38.4, 0], [40, 0.55], [41, 0.85], [42, 1.06], [43, 1], [44, 0.86], [45, 0.6], [46, 0.3], [47, 0]]) * k; if (s < 0.05) return;
  const star = (h, w, q) => { const p = new Path2D(); p.moveTo(0, -h); p.quadraticCurveTo(q, -q, w, 0); p.quadraticCurveTo(q, q, 0, h); p.quadraticCurveTo(-q, q, -w, 0); p.quadraticCurveTo(-q, -q, 0, -h); return p; };
  g.save(); g.translate(230, 166); g.rotate((1 - s) * 0.5 * (f < 42 ? -1 : 1)); g.scale(s, s); g.lineJoin = 'miter'; g.miterLimit = 6; g.strokeStyle = C.mark; g.lineWidth = 2.6; const p = star(25, 22, 1.6); g.stroke(p); g.fillStyle = C.acc; g.fill(p); g.fillStyle = C.card; g.fill(star(17, 14, 1)); g.restore();
}

// ───────── one drawing ─────────
// `now` is the flip being drawn and `was` is whatever is still in the air from the one before it.
function drawing(g, C, now, was) {
  const f = now.f, sp = now.on ? now : was?.on ? was : null, dr = !now.on ? now : was && !was.on ? was : null, k = sp === was && was ? was.k : 1, s = sp ? sp.f : 0, wet = sp && s >= 11.6 && s < 39;
  const hit = now.on ? table(f, [[11.5, 0], [12, 2.6], [13, 1.6], [14, -1], [15, 0.4], [16, 0]]) : -table(f, [[8, 0], [9, 2.2], [10, -0.8], [11, 0]]);   // the housing takes the blow
  const full = (now.on && f >= 29), empty = !now.on && f >= 14.5;
  g.save(); g.translate(hit, 0);
  // the inside of the track
  g.save(); g.clip(INSIDE); g.fillStyle = full ? C.pri : C.track; g.fillRect(40, 176, 224, 110);
  if (dr && !empty && dr.f < 14.5) {
    const y = drainTop(dr.f, dr.from), d = dr.f;
    if (y < 172) { g.fillStyle = C.pri; g.fillRect(40, 176, 224, 110); }
    else { const turn = (x) => (x + d * 12) / 64 * TAU; water(g, C, (x) => y - 5.5 * Math.cos(turn(x)) * mid(d, 2, 5) * mid(d, 11.4, 8.6) + (x - 150) * 0.16 * Math.sin(d * 0.52), turn, d, 44, 257, { foam: 7, body: C.pri }); }
  }
  if (sp === now && s > 25.5 && s < 29) { const y = floodTop(s), turn = (x) => (x - s * 11) / 74 * TAU; water(g, C, (x) => y - 5 * Math.cos(turn(x)) + (150 - x) * 0.2, turn, s, 44, 257, { foam: 4.5, body: C.pri, deep: false }); }
  let wave = null, wp = null, loose = null;
  if (wet) {
    if (s >= 24) loose = (x) => swell(s, x) + (1 - k) * 46;
    else { wp = key(WAVE, s); wp = [...wp, 214,292, 40,292]; if (k < 1) wp = wp.map((v, i) => (i % 2 ? v + (1 - k) * 46 : v)); wave = trace(wp, new Set([0, 25, 26, 27])); ink(g, wave, 4.4, C.line, (i) => (i > 25 ? 0 : 1), s); }
  }
  g.restore();
  g.strokeStyle = C.ink; g.lineWidth = 6.8; g.stroke(HOUSE);
  // the crown, over the edge of the housing. All the ink goes down before the white does, so where the two waters meet there is no line.
  const cr = sp && s >= 14.6 && s < 26 && k > 0.04 ? crownAt(s, sp.seed, k) : null, cp = cr && trace(cr[0]);
  if (cp) ink(g, cp, 4.5, C.line, crownPress(s, sp.seed), sp.seed + Math.floor(s / 2));
  g.save(); g.clip(INSIDE);
  if (loose) water(g, C, loose, (x) => swellAt(s, x), s, 44, 206, { foam: table(s, [[25, 10], [32, 9.5], [36, 5], [38, 3]]) });
  if (wave) {
    const p = path(wave), sink = (1 - k) * 46; g.fillStyle = C.card; g.fill(p); g.save(); g.clip(p); if (s >= 12.6) { g.translate(0, sink); g.fillStyle = C.lav; for (const [row, cut] of [[CURL_SHADE, [2, 0]], [FLOOR_SHADE, [0, 2, 3, 7, 8]], [KNOB_SHADE, [0, 5, 6]]]) g.fill(path(trace(key(row, s), new Set(cut)))); }
    else { g.fillStyle = C.lav; g.fill(path(trace([112,251, 134,250, 156,257, 190,262, 190,290, 125,290, 142,264, 126,255], new Set([0, 3, 4, 5, 6])))); g.fillStyle = C.deep; g.fill(path(trace([128,279, 146,271, 142,264, 156,260, 175,264, 196,279], new Set([0, 2, 5])))); }
    if (s > 21.5) { g.fillStyle = C.deep; g.fill(path(trace([104,279, 118,269, 134,270, 150,267, 164,271, 184,279], new Set([0, 5])))); }
    g.restore();
  }
  g.restore();
  if (cp) { const p = path(cp); g.fillStyle = C.card; g.fill(p); g.save(); g.clip(p); g.fillStyle = C.lav; g.fill(path(trace(cr[1], CROWN_CUTS))); g.restore(); }
  if (sp && s >= 13.6 && s < 14.6) drop(g, C, 196, 183, 7 * k, 1.4, 0.4, 3);   // the first bulge, before it breaks
  // the knob
  if (now.on) {
    if (f < 5) { const r = table(f, [[0, 139], [1, 139.6], [2, 141.5], [3, 146], [4, 156]]) - 1, rx = (r - 54.5) / 2; speedLines(g, C, f); knob(g, C, 54.5 + rx, 230.6, rx, 42.6 - 0.12 * (rx - 41.8), 3.1); }
    else if (f < ON_HIT) smear(g, C, f);
    else { const q = table(f, [[12.5, 0.92], [13, 0.93], [14, 1.03], [15, 0.99], [16, 1], [30, 1], [31, 0.985], [32.5, 1.012], [34, 0.994], [36, 1]]), rx = 45.4 * q; knob(g, C, 254.4 - rx, 229.4, rx, 45.4 * (1 + (1 - q) * 0.35), 4.4, table(f, [[28, 0], [29, 0.7], [30, 1.08], [31, 1]]), 0.12 * Math.sin((f - 30) * 1.3) * mid(f, 37, 31)); }
  } else {
    const m = table(f, [[2, 5], [3, 6], [4, 7], [5, 8], [6, 9], [7, 10.4], [8, 11.6], [9, 12]]);
    if (f < 2) { const rx = table(f, [[0, 45.4], [1, 49], [2, 53]]), R = table(f, [[0, 254.4], [1, 252.6]]); knob(g, C, R - rx, table(f, [[0, 229.4], [1, 230.6]]), rx, table(f, [[0, 45.4], [1, 42.4]]), table(f, [[0, 4.4], [1, 3.2]]), was ? 0 : 1 - f * 0.6); }
    else if (f < OFF_HIT) smear(g, C, m, true);
    else { const q = table(f, [[8.5, 0.9], [9, 0.92], [10, 1.05], [11, 0.985], [12.5, 1]]), rx = 41.8 * q; knob(g, C, 54.5 + rx, 230.6, rx, 42.6 * (1 + (1 - q) * 0.3), 3.1); }
  }
  g.restore();
  // everything in the air
  if (now.on) speedLines(g, C, f); else speedLines(g, C, table(f, [[1, 4.4], [2, 5], [6, 9], [9, 12.6]]), true);
  if (sp) { drops(g, C, DROPS, s, sp.seed, k, 168, 214); wedges(g, C, s, k); word(g, C, s, k); if (sp === now) arcs(g, C, s); glint(g, C, s, k); }
  if (!now.on) { drops(g, C, OFF_DROPS, f, now.seed, 1, 96, 214); arcs(g, C, f, true, 22); }
}

// ───────── the control ─────────
const probe = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
const rgb = (css, or) => { probe.fillStyle = or; probe.fillStyle = css; probe.clearRect(0, 0, 1, 1); probe.fillRect(0, 0, 1, 1); return [...probe.getImageData(0, 0, 1, 1).data].slice(0, 3); };
const VAR = { ink: ['--sk-ink', '#1d1a4a'], track: ['--sk-track', '#c9cbe0'], pri: ['--sk-pri', '#8f8df7'], soft: ['--sk-soft', '#b8b3ff'], acc: ['--sk-acc', '#ff5fa8'], card: ['--sk-card', '#ffffff'] };
const dye = (c, l) => { const hi = Math.max(...c), lo = Math.min(...c), s = Math.min(0.78, (hi - lo) / Math.max(1, 255 - Math.abs(hi + lo - 255))); return c.map((v) => (l + s * Math.min(l, 1 - l) * (hi === lo ? 0 : 2 * (v - lo) / (hi - lo) - 1)) * 255); };   // the same hue, at lightness l
function palette(raw) {
  const v = {}; for (const n in VAR) v[n] = rgb(raw[n] || VAR[n][1], VAR[n][1]);
  const mix = (a, b, t) => a.map((c, i) => clamp(Math.round(lerp(c, b[i], t)), 0, 255)), css = (c) => `rgb(${c})`, dark = v.ink[0] * 0.3 + v.ink[1] * 0.59 + v.ink[2] * 0.11 > 128;
  const deep = dye(v.pri, (Math.max(...v.pri) + Math.min(...v.pri)) / 510 - 0.1), line = dark ? mix(v.ink, v.soft, 0.35) : dye(v.pri, 0.29);   // the ink is the water's own colour, gone dark. Light ink means a dark page, so there it stays light.
  return { ink: css(dark ? v.ink : mix(v.ink, line, 0.55)), track: css(v.track), pri: css(v.pri), soft: css(mix(v.soft, v.pri, 0.3)), lav: css(mix(v.soft, v.pri, 0.6)), deep: css(deep), line: css(mix(line, v.ink, 0.15)), mark: css(dark ? v.soft : mix(line, v.acc, 0.12)), acc: css(v.acc), card: css(v.card) };
}

class SakugaToggle extends fx.Base {
  static delegates = true;
  static formAssociated = true;
  static observedAttributes = ['checked', 'disabled', 'label'];
  static css = `
    :host { --w: var(--sk-toggle-w, 108px); width: var(--w); height: calc(var(--w) / 2); margin: calc(var(--w) * .8241) calc(var(--w) * .1945) calc(var(--w) * .1852); }   /* the splash is bigger than the button: this keeps room for all of it */
    .tog { position: relative; display: block; width: 100%; height: 100%; padding: 0; border: 0; border-radius: 999px; background: none; cursor: pointer; }
    .tog:disabled { cursor: not-allowed; opacity: .5; }
    canvas { position: absolute; left: 50%; top: 50%; width: calc(var(--w) * 1.3889); height: calc(var(--w) * 1.5046); margin: calc(var(--w) * -1.0704) 0 0 calc(var(--w) * -.69445); pointer-events: none; }`;
  get checked() { return this.hasAttribute('checked'); }
  set checked(v) { this.toggleAttribute('checked', !!v); }
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(v) { this.toggleAttribute('disabled', !!v); }
  get value() { return this.getAttribute('value') || 'on'; }
  attributeChangedCallback(name) {
    if (!this.b) return;
    if (name === 'checked') { const on = this.checked; this.b.setAttribute('aria-checked', String(on)); if (!this.flipping) this.rest(on); this.form(); }
    if (name === 'disabled') this.b.disabled = this.disabled;
    if (name === 'label') this.b.setAttribute('aria-label', this.getAttribute('label') || 'Toggle');
  }
  form() { this.internals.setFormValue(this.checked ? this.value : null); }
  render() {
    return `<button class="tog" type="button" role="switch" part="switch" aria-checked="${this.checked}" aria-label="${fx.esc(this.getAttribute('label') || 'Toggle')}"${this.disabled ? ' disabled' : ''}><canvas aria-hidden="true"></canvas></button>`;
  }
  setup() {
    this.b = this.$('.tog'); this.cv = this.$('canvas'); this.c = this.cv.getContext('2d'); this.look = ''; this.idle = 0;
    this.rest(this.checked);
    // the wind-up starts under the finger, so the dash leaves the moment it lifts
    this.b.addEventListener('pointerdown', (e) => { if (e.button || this.disabled || fx.calm || !this.still) return; this.now = { on: !this.checked, f: 0, rate: 1, held: true, seed: Math.random() * 1000, from: 160 }; });
    const drop = () => { const n = this.now; if (n.held) fx.later(80, () => { if (this.now === n && n.held) { n.held = false; n.rate = -1; } }); };
    for (const t of ['pointerup', 'pointerleave', 'pointercancel']) this.b.addEventListener(t, drop);
    this.b.addEventListener('click', () => this.flip());
    this.form();
  }
  get still() { const n = this.now; return !this.was && n.rate > 0 && n.f >= (n.on ? ON_END : OFF_END); }
  rest(on) { this.now = { on, f: on ? ON_END : OFF_END, rate: 1, seed: 0, from: 160 }; this.was = null; this.acc = 0; this.stale = true; }
  // what a click does: flip it and draw it
  flip() {
    if (this.disabled) return; const on = !this.checked, n = this.now;
    this.flipping = true; this.checked = on; this.flipping = false;
    if (fx.calm) this.rest(on);
    else if (n.held) n.held = false;                                                                  // already winding up
    else if (n.f < (n.on ? ON_HIT : OFF_HIT)) n.rate = n.on === on ? 1 : -1.5;                            // still on its way: turn round where it is
    else {
      const from = n.on ? (n.f >= 29 ? 160 : floodTop(n.f)) : 160;
      this.was = this.still ? null : Object.assign(n, { k: 1 }); this.now = { on, f: 0, rate: 1, seed: Math.random() * 1000, from }; this.acc = 0;
    }
    this.stale = true; this.dispatchEvent(new Event('change', { bubbles: true }));
  }
  draw() {
    const w = this.cv.getBoundingClientRect().width * Math.min(3, devicePixelRatio || 1), W = Math.max(1, Math.round(w)), H = Math.round(W * FH / FW), g = this.c;
    if (this.cv.width !== W || this.cv.height !== H) { this.cv.width = W; this.cv.height = H; }
    g.setTransform(W / FW, 0, 0, W / FW, 0, 0); g.clearRect(0, 0, FW, FH); drawing(g, this.C, this.now, this.was); this.stale = false; this.drawn = W;
  }
  // colours come from the page, so look now and then in case they, or the size, have changed
  check() {
    const s = getComputedStyle(this), raw = {}; for (const n in VAR) raw[n] = s.getPropertyValue(VAR[n][0]).trim(); const look = Object.values(raw).join('|');
    if (look !== this.look) { this.look = look; this.C = palette(raw); this.stale = true; }
    if (this.drawn !== Math.max(1, Math.round(this.cv.getBoundingClientRect().width * Math.min(3, devicePixelRatio || 1)))) this.stale = true;
  }
  frame(dt) {
    if (!this.C || (this.idle += dt) > 0.25) { this.idle = 0; this.check(); }
    if (!this.still) {
      this.acc += dt * FPS;
      while (this.acc >= 0.97) { // under 1, so rounded frame timestamps cannot miss a beat
        this.acc -= 1; this.stale = true; const n = this.now, end = n.on ? ON_END : OFF_END;
        n.f = Math.min(n.held ? (n.on ? 3 : 1) : end, n.f + n.rate); if (n.f <= 0 && n.rate < 0) { const w = this.was; this.rest(!n.on); this.was = w; }
        const w = this.was; if (w) { w.f += 1; if (w.on) w.k -= 0.2; if (w.f >= (w.on ? ON_END : OFF_END) || w.k <= 0.01) this.was = null; }
      }
    }
    if (this.stale) this.draw();
  }
}
fx.define('sakuga-toggle', SakugaToggle);
}

component(window.SakugaFX);
})();
