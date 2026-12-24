export const readJson = (key) => {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null');
  } catch {
    return null;
  }
};

// The shop signed in on this device
export const shopId = () => {
  const user = readJson('duka_user');
  return user?._id || user?.id || null;
};
