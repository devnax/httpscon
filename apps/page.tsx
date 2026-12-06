import React from "react";
import router from "./client";

const page = () => {
  return (
    <div>
      <button
        onClick={async () => {
          const value = await router.post("/example", {
            body: {
              name: "nax",
            },
          });
          console.log(value);
        }}
      >
        Click me
      </button>
      <input
        type="file"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (file) {
            await router.uploadFile(file, (progress) => {
              console.log(`Upload progress: ${progress}%`);
            });
          }
        }}
      />
    </div>
  );
};

export default page;
